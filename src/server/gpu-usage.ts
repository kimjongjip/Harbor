import type { DebateGpu } from "../shared/debate.js";
import type { HostConfig } from "../shared/types.js";

/**
 * Which server and which GPU a debate turn uses. A CLI often reaches its
 * GPU server with ssh from inside its own shell, so Harbor reads the ssh
 * destinations in the commands it reports, matches them to the servers
 * Harbor knows, and asks those servers (nvidia-smi, /proc) for the user's
 * own GPU processes. A process counts for a turn when it started while the
 * turn ran, after the turn last connected to that server. Commands are only
 * read here and never stored: they can hold passwords.
 */

export type SshTarget = { user?: string; host: string; port?: number };

/** ssh options that take a value. */
const valued = new Set("bcDEeFIiJLlmOoQRSWwBp".split(""));

/** The destinations of the ssh commands in one shell command. */
export function sshTargets(command: string): SshTarget[] {
  const found: SshTarget[] = [];
  const pattern = /(?:^|[\s;&|('"`])(?:[\w.~-]*\/)?ssh(?=[ \t])/g;
  for (const match of command.matchAll(pattern)) {
    const rest = command.slice(match.index + match[0].length);
    const raw = rest.split(/[\s;&|()]+/).filter(Boolean).slice(0, 40);
    // A quote that closes on an option ends the ssh command there, as in
    // rsync -e "ssh -p 22": what follows is not its destination.
    const closes = (t: string) => /[^'"`]['"`]+$/.test(t) && !/^['"`]/.test(t);
    let user: string | undefined;
    let port: number | undefined;
    for (let i = 0; i < raw.length; i++) {
      const token = raw[i].replace(/^['"`]+|['"`]+$/g, "");
      if (!token) continue;
      if (token.startsWith("-") && token.length > 1) {
        const flag = token[1];
        if (!valued.has(flag)) {
          if (closes(raw[i])) break;
          continue;
        }
        const next = token.length > 2 ? raw[i] : raw[++i] || "";
        const value = (token.length > 2 ? token.slice(2) : next).replace(/^['"`]+|['"`]+$/g, "");
        if (flag === "p" && /^\d{1,5}$/.test(value)) port = Number(value);
        if (flag === "l" && value) user = value;
        if (closes(next)) break;
        continue;
      }
      const url = /^ssh:\/\/(?:([^@/\s]+)@)?([^:/\s]+)(?::(\d{1,5}))?/.exec(token);
      const plain = /^(?:([^@\s]+)@)?([A-Za-z0-9._-]+)$/.exec(token);
      const destination = url || plain;
      const at = url?.[3] ? Number(url[3]) : port;
      if (destination && /[A-Za-z0-9]/.test(destination[2]))
        found.push({
          ...(destination[1] || user ? { user: destination[1] || user } : {}),
          host: destination[2],
          ...(at ? { port: at } : {}),
        });
      break;
    }
  }
  return found;
}

/** The Harbor servers a command connects to with ssh: by address or by
 * the server's name (a common ssh alias), and by port and user when the
 * command gives them. */
export function hostsInCommand(
  command: string,
  hosts: readonly Pick<HostConfig, "id" | "kind" | "name" | "address" | "port" | "username">[],
) {
  const ids: string[] = [];
  for (const target of sshTargets(command)) {
    const name = target.host.toLowerCase();
    for (const h of hosts) {
      if (h.kind !== "ssh") continue;
      if (h.address.toLowerCase() !== name && h.name.toLowerCase() !== name) continue;
      if (target.port !== undefined && h.port !== target.port) continue;
      if (target.user !== undefined && h.username && h.username !== target.user) continue;
      if (!ids.includes(h.id)) ids.push(h.id);
    }
  }
  return ids;
}

export type GpuJob = {
  pid: number;
  gpu: number;
  memoryMiB: number;
  task?: string;
  /** When the process started, by the server's clock (seconds). */
  startedAt: number;
};
/** One look at a server: its clock and the user's GPU processes. */
export type GpuProbe = { now: number; jobs: GpuJob[] };

/** Runs on the server with python3: the user's own processes on each GPU.
 * Only file names of the program leave the server, never its arguments. */
export const gpuProbeScript = String.raw`import json,os,re,subprocess,time
r={'now':time.time(),'jobs':[]}
def q(a):
 return subprocess.run(['nvidia-smi','--query-'+a,'--format=csv,noheader,nounits'],capture_output=True,text=True,timeout=5).stdout.splitlines()
try:
 idx={}
 for l in q('gpu=index,uuid'):
  p=[x.strip() for x in l.split(',')]
  if len(p)>=2 and p[0].isdigit(): idx[p[1]]=int(p[0])
 hz=os.sysconf('SC_CLK_TCK');boot=0
 with open('/proc/stat') as f:
  for line in f:
   if line.startswith('btime'): boot=int(line.split()[1])
 uid=os.getuid()
 for l in q('compute-apps=pid,gpu_uuid,used_gpu_memory'):
  p=[x.strip() for x in l.split(',')]
  if len(p)<3 or not p[0].isdigit() or p[1] not in idx: continue
  root='/proc/'+p[0]
  try:
   if os.stat(root).st_uid!=uid: continue
   with open(root+'/stat') as f: fields=f.read().rsplit(')',1)[1].split()
   with open(root+'/cmdline','rb') as f: args=f.read(8192).decode('utf-8','replace').split('\0')
   names=[os.path.basename(x)[:80] for x in args[1:] if re.fullmatch(r'[A-Za-z0-9_./:-]+\.(py|sh|ipynb)',x)]
   if re.fullmatch(r'python[0-9.]*',os.path.basename(args[0])) and '-m' in args[:-1]:
    m=args[args.index('-m')+1]
    if re.fullmatch(r'[A-Za-z_][A-Za-z0-9_.]{0,79}',m): names.insert(0,'-m '+m)
   r['jobs'].append({'pid':int(p[0]),'gpu':idx[p[1]],'memoryMiB':int(p[2]) if p[2].isdigit() else 0,'task':' '.join([os.path.basename(args[0])[:40]]+names[:2]),'startedAt':boot+int(fields[19])/hz})
  except (OSError,ValueError,IndexError): pass
except Exception: pass
print(json.dumps(r))`;

export function parseGpuProbe(text: string): GpuProbe | undefined {
  try {
    const raw = JSON.parse(text.trim().split("\n").at(-1) || "");
    if (typeof raw?.now !== "number" || !Array.isArray(raw.jobs)) return;
    const jobs: GpuJob[] = [];
    for (const j of raw.jobs.slice(0, 64))
      if (
        Number.isSafeInteger(j?.pid) &&
        Number.isSafeInteger(j?.gpu) &&
        j.gpu >= 0 &&
        typeof j.startedAt === "number"
      )
        jobs.push({
          pid: j.pid,
          gpu: j.gpu,
          memoryMiB: Number.isFinite(j.memoryMiB) ? Math.max(0, Math.round(j.memoryMiB)) : 0,
          ...(typeof j.task === "string" && j.task ? { task: j.task.slice(0, 120) } : {}),
          startedAt: j.startedAt,
        });
    return { now: raw.now, jobs };
  } catch {
    return;
  }
}

/** A running turn as the GPU watch sees it. */
export type GpuTurn = {
  key: string;
  /** When the turn started, by Harbor's clock (ms). */
  started: number;
  /** Servers the turn connected to and when it last did (ms). */
  touches: Map<string, number>;
};

/** Which turn started each of the user's GPU processes on one server.
 * The server's clock may differ from Harbor's, so start times are moved by
 * the difference between the two clocks at the time of the look. */
export function attributeGpu(
  hostId: string,
  probe: GpuProbe,
  turns: readonly GpuTurn[],
  localNow = Date.now(),
) {
  const offset = probe.now * 1000 - localNow;
  const result = new Map<string, GpuJob[]>();
  for (const job of probe.jobs) {
    const started = job.startedAt * 1000 - offset;
    const candidates = turns.filter(
      (t) => t.touches.has(hostId) && started >= t.started - 3000,
    );
    if (!candidates.length) continue;
    // The turn that connected last before the process started; when two
    // turns run at once (round 1), that is the one that launched it.
    const before = candidates.filter((t) => t.touches.get(hostId)! <= started + 5000);
    const pick = (before.length ? before : candidates).reduce((a, b) =>
      b.touches.get(hostId)! > a.touches.get(hostId)! ? b : a,
    );
    result.set(pick.key, [...(result.get(pick.key) || []), job]);
  }
  return result;
}

/** One entry per GPU: memory added up, program names merged. */
export function gpuByIndex(hostId: string, host: string, jobs: readonly GpuJob[]): DebateGpu[] {
  const by = new Map<number, DebateGpu>();
  for (const job of jobs) {
    const old = by.get(job.gpu);
    const tasks = [...new Set([...(old?.task ? old.task.split(", ") : []), ...(job.task ? [job.task] : [])])];
    by.set(job.gpu, {
      hostId,
      host,
      gpu: job.gpu,
      memoryMiB: (old?.memoryMiB || 0) + job.memoryMiB,
      ...(tasks.length ? { task: tasks.slice(0, 3).join(", ").slice(0, 160) } : {}),
    });
  }
  return [...by.values()].sort((a, b) => a.gpu - b.gpu);
}
