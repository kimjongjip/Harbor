import {
  NOTE_EVIDENCE_LIMIT,
  NOTE_FIELD_LIMIT,
  NOTE_METRICS_LIMIT,
  NOTE_METRIC_NAME_LIMIT,
  NOTE_PATH_LIMIT,
  NOTE_POST_LIMIT,
  NOTE_TEXT_LIMIT,
  NOTE_TOPIC_LIMIT,
  NOTE_TO_LIMIT,
  NOTE_UNIT_LIMIT,
  NOTE_WORK_LIMIT,
} from "../shared/notes.js";
import { DAY_RESULT_LIMIT, DAY_TITLE_LIMIT, dayOutcomes } from "../shared/day.js";
import { HARBOR_VERSION } from "../shared/version.js";
import { noteSecrets } from "./note-store.js";

/** What JavaScript's \s and \S match, for inside [ ] of a Python pattern,
 * whose own \s differs. */
const space = String.raw`\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff`;
const notSpace = String.raw`\x00-\x08\x0e-\x1f!-\x9f\xa1-\u167f\u1681-\u1fff\u200b-\u2027\u202a-\u202e\u2030-\u205e\u2060-\u2fff\u3001-\ufefe\uff00-\uffff`;

/** One of the store's patterns as a Python literal and its flags. */
export function notePythonPattern(pattern: RegExp) {
  let set = false,
    source = "";
  for (const [part] of pattern.source.matchAll(/\\?[^]/g)) {
    if (part === "[") set = true;
    else if (part === "]") set = false;
    const chars = { "\\s": space, "\\S": notSpace }[part];
    source += chars ? (set ? chars : `[${chars}]`) : part;
  }
  return `(${JSON.stringify(source)}, ${pattern.ignoreCase ? "re.I" : "0"})`;
}

/** Stands where a copy was too long for a server. */
export const noteCut = "(너무 길어 여기서 잘렸습니다. 전체는 사용자 PC의 Harbor에 있습니다.)";

/**
 * Two small Python programs for a server's copy of the notes. Servers get no
 * Harbor installation; python3 is what the hooks already need there.
 *
 * ~/.harbor/notes.py          read, search and hand lines back
 * ~/.harbor/notes/index-*.json which folder and tab belongs to which project,
 *                             one per server registered in Harbor: servers
 *                             can share one home folder
 * ~/.harbor/notes/index-*.last the number of the last exchange for that server
 * ~/.harbor/notes/<id>/       NOTES.md and ARCHIVE.md, read only
 * ~/.harbor/notes/inbox/      new lines waiting for Harbor
 *
 * A server never edits its copy. Each new line is its own file in the inbox,
 * so two AIs writing at once cannot lose one another's lines, and lines
 * written while Harbor is closed wait there.
 */
export const noteScript = String.raw`#!/usr/bin/env python3
"""Harbor notes on this server. Reads the copy and hands new lines to Harbor."""
import argparse, hashlib, io, json, math, os, re, sys, tempfile, time, uuid

HARBOR = '${HARBOR_VERSION}'

ROOT = os.path.join(os.path.expanduser('~'), '.harbor', 'notes')
CUT = u'${noteCut}'
KINDS = {'facts': u'알아낸 사실', 'trials': u'시도 기록', 'board': u'게시판', 'work': u'지금 하는 일'}
# The same limits, white space and secrets as Harbor's own check.
SPACE = r'[${space}]+'
SECRETS = [re.compile(source, flags | re.ASCII) for source, flags in (
    ${noteSecrets.map(notePythonPattern).join(",\n    ")},
)]
NUMBER = r'[-+]?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?'
AFTER = r' ?(?![-+]?[0-9.,]|[eE][-+]?[0-9])'
METRIC = re.compile(r'^([^=]+?) ?= ?(' + NUMBER + ')' + AFTER + r'([^ (]*) ?(?:\((?:기준|baseline) ?:? ?(' + NUMBER + ')(?:' + AFTER + r'[^()]*)?\))?$')


def fail(message):
    sys.stderr.write(message + '\n')
    sys.exit(1)


def text(value):
    """An argument or path as it was typed, whatever the locale."""
    return os.fsencode(value).decode('utf-8', 'replace')


def here():
    try:
        return text(os.getcwd())
    except OSError:
        # The folder is gone, but the shell still says where it was.
        return text(os.environ.get('PWD', ''))


def units(value):
    """The string as JavaScript's patterns see it, one character per UTF-16 unit."""
    raw = value.encode('utf-16-le', 'surrogatepass')
    return ''.join(chr(raw[i] | raw[i + 1] << 8) for i in range(0, len(raw), 2))


def limited(label, value, limit):
    # Code points, as the store's schema counts.
    if len(value) > limit:
        fail(u'%s: %d자입니다. %d자까지 적을 수 있으니 줄여서 다시 적으세요.' % (label, len(value), limit))
    return value


def line(label, value, limit):
    return limited(label, re.sub(SPACE, ' ', value or '').strip(' '), limit)


def required(label, value):
    if not value:
        fail(u'%s: 비어 있습니다. 내용을 적으세요.' % label)
    return value


def secret(value):
    if isinstance(value, dict):
        value = list(value.values())
    if isinstance(value, list):
        return any(secret(v) for v in value)
    return isinstance(value, str) and any(p.search(units(value)) for p in SECRETS)


def load(name, default=None):
    try:
        with open(os.path.join(ROOT, name), encoding='utf-8', errors='replace') as f:
            return f.read()
    except OSError:
        return default


def terminal():
    token = os.environ.get('HARBOR_SESSION_TOKEN', '')
    return hashlib.sha256(token.encode()).hexdigest() if token else ''


def exchanged(name):
    try:
        return int(load(name[:-5] + '.last', ''))
    except ValueError:
        return 0


def indexes():
    found = []
    try:
        # The one Harbor looked at last goes first: another may be of a server
        # that was deleted there.
        names = sorted(sorted(os.listdir(ROOT)), key=exchanged, reverse=True)
    except OSError:
        return found
    for name in names:
        if re.match(r'^index-[0-9a-f]{10}\.json$', name):
            try:
                index = json.loads(load(name, ''))
            except ValueError:
                continue
            if isinstance(index, dict):
                found.append(index)
    return found


def project(index, cwd):
    best = None
    for folder in index.get('folders', []):
        base = folder['path'].rstrip('/') or '/'
        inside = cwd == base or (not folder.get('exact') and cwd.startswith('/' if base == '/' else base + '/'))
        if inside and (best is None or len(base) > len(best[0])):
            best = (base, folder['id'])
    return best[1] if best else None


def open_project():
    every = indexes()
    if not every:
        fail(u'이 서버에 Harbor 노트 사본이 없습니다.')
    mine = terminal()
    own = [i for i in every if mine and mine in i.get('terminals', {})]
    # A symlinked folder may be linked under either of its names.
    places = [here(), text(os.environ.get('PWD', ''))]
    try:
        places.append(text(os.path.realpath(os.getcwd())))
    except OSError:
        pass
    places = [p for p in places if p.startswith('/')]
    found = []
    for index in own or every:
        tab = index.get('terminals', {}).get(mine) or {}
        if 'project' in tab:
            # The user chose for this conversation; empty means no notes.
            if tab['project']:
                return index, tab['project']
            continue
        found += [(index, p) for p in (project(index, cwd) for cwd in places) if p][:1]
    # A new tab is in no index yet, and two Harbors can use this folder.
    if mine and not own and len({p for _, p in found}) > 1:
        fail(u'이 대화의 프로젝트가 아직 확인되지 않았습니다. 잠시 뒤 다시 실행하세요. 계속 안 되면 노트 없이 하던 일을 계속하세요.')
    if found:
        return found[0]
    fail(u'이 폴더는 아직 프로젝트에 연결되지 않았습니다. 사용자가 Harbor에서 프로젝트를 고르면 쓸 수 있습니다. 노트 없이 계속하세요.')


def section(body, title):
    parts = re.split(r'\n(?=## )', body)
    return '\n'.join(p for p in parts if p.startswith('## ' + title)).strip()


def waiting(found):
    """Lines this server wrote that Harbor has not merged yet."""
    folder = os.path.join(ROOT, 'inbox')
    lines = []
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return lines
    for name in names:
        if not name.endswith('.json'):
            continue
        try:
            with open(os.path.join(folder, name), encoding='utf-8') as f:
                item = json.load(f)
        except (OSError, ValueError, RecursionError):
            continue
        if not isinstance(item, dict) or item.get('project') != found or item.get('action') in ('done', 'result'):
            continue
        note = item.get('note')
        if not isinstance(note, dict):
            continue
        said = [note[k] for k in ('text', 'outcome', 'result', 'reason') if isinstance(note.get(k), str)]
        lines.append(u'- (아직 합쳐지지 않음) ' + ' '.join(' '.join(said).split()))
    return lines


def read(args):
    index, found = open_project()
    if args.section == 'archive':
        print(load(os.path.join(found, 'ARCHIVE.md'), u'(없음)'))
        return
    body = load(os.path.join(found, 'NOTES.md'), u'(없음)')
    if args.section == 'goal':
        print('\n\n'.join(filter(None, (section(body, t) for t in (u'목표', u'고정 조건')))) or u'(없음)')
        return
    if args.section in KINDS:
        body = section(body, KINDS[args.section]) or u'(없음)'
    print(body)
    lines = waiting(found)
    if lines:
        print(u'\n## 이 서버에서 적은 새 메모\n')
        print('\n'.join(lines))
    if args.section == 'all':
        for key in ('server', 'common'):
            if index.get(key):
                body = section(load(os.path.join(index[key], 'NOTES.md'), ''), KINDS['facts'])
                if body:
                    print(u'\n# ' + (u'이 서버' if key == 'server' else u'공통') + '\n')
                    print(body)


def search(args):
    index, found = open_project()
    words = [w.lower() for w in args.words]
    bodies = [load(os.path.join(found, name), '') for name in ('NOTES.md', 'ARCHIVE.md')]
    bodies += [load(os.path.join(index[key], 'NOTES.md'), '') for key in ('server', 'common') if index.get(key)]
    lines = [l for body in bodies for l in body.split('\n') if l.startswith('- ')] + waiting(found)
    hits = [l for l in lines if all(w in l.lower() for w in words)]
    print('\n'.join(hits[:60]) if hits else u'찾은 항목이 없습니다.')
    if any(CUT in body for body in bodies):
        print(u'(노트가 너무 길어 이 서버의 사본에는 오래된 줄이 빠져 있습니다. 찾는 것이 더 있을 수 있습니다.)')


def hand_over(index, found, action, note=None):
    if note is not None and secret(note):
        fail(u'비밀번호나 토큰으로 보이는 내용이 있어 적지 않았습니다. 그 부분을 빼고 적으세요.')
    now = int(time.time() * 1000)
    item = {'id': '%013d-%s' % (now, uuid.uuid4().hex[:12]), 'project': found, 'at': now,
            'host': index.get('host', ''), 'terminal': terminal(), 'cwd': here(), 'action': action}
    if note is not None:
        item['note'] = note
    folder = os.path.join(ROOT, 'inbox')
    temp = None
    try:
        os.makedirs(folder, mode=0o700, exist_ok=True)
        fd, temp = tempfile.mkstemp(dir=folder, prefix='.new-')
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(item, f, ensure_ascii=False)
        os.replace(temp, os.path.join(folder, item['id'] + '.json'))
    except OSError as error:
        if temp:
            try:
                os.unlink(temp)
            except OSError:
                pass
        fail(u'노트를 적지 못했습니다: %s' % error)


def number(typed, value):
    result = float(value.replace(',', ''))
    if not math.isfinite(result):
        fail(u'너무 큰 숫자입니다: ' + typed)
    return result


def metric(typed):
    match = METRIC.match(re.sub(SPACE, ' ', typed).strip(' '))
    if not match:
        fail(u'숫자는 "이름=값 단위" 또는 "이름=값 단위 (기준 값)"으로 적으세요: ' + typed)
    result = {'name': line(u'숫자의 이름', match.group(1), ${NOTE_METRIC_NAME_LIMIT}), 'value': number(typed, match.group(2))}
    if match.group(3):
        result['unit'] = line(u'숫자의 단위', match.group(3), ${NOTE_UNIT_LIMIT})
    if match.group(4):
        result['baseline'] = number(typed, match.group(4))
    return result


def evidence(typed):
    """Whole paths: Harbor looks for the file from another folder."""
    if len(typed) > ${NOTE_EVIDENCE_LIMIT}:
        fail(u'--evidence는 ${NOTE_EVIDENCE_LIMIT}개까지 적을 수 있습니다.')
    paths = []
    for path in typed:
        path = re.sub(r'^~[A-Za-z0-9._-]*(?=/|$)', lambda m: text(os.path.expanduser(m.group())), path)
        if not os.path.isabs(path):
            if not here():
                fail(u'지금 폴더가 없어졌습니다. 결과 파일을 전체 경로로 적으세요.')
            path = os.path.join(here(), path)
        path = limited('--evidence', os.path.normpath(path), ${NOTE_PATH_LIMIT})
        if re.search(r'[\x00-\x1f\x7f]', path):
            fail(u'파일 경로를 확인하세요: ' + path)
        paths.append(path)
    missing = [p for p in paths if not os.path.exists(p.encode('utf-8'))]
    if missing:
        fail(u'결과 파일을 찾지 못했습니다: ' + ', '.join(missing))
    return paths


def entry_ids(option, typed, letter, limit):
    if len(typed) > limit:
        fail(u'%s는 %d개까지 적을 수 있습니다.' % (option, limit))
    for value in typed:
        if not re.match(r'^' + letter + r'[0-9]{1,11}\Z', value, re.I):
            fail(u'%s에는 %s12처럼 노트에 있는 번호를 적으세요: %s' % (option, letter, value))
    return [value.upper() for value in typed]


def add(args):
    note = {'kind': args.kind, 'text': required(u'내용', line(u'내용', args.text, ${NOTE_TEXT_LIMIT}))}
    if args.kind == 'trial':
        if args.topic is not None:
            fail(u'--topic은 사실(add fact)에만 씁니다. --topic을 빼고 다시 적으세요.')
        if args.server:
            fail(u'서버 노트에는 fact만 적을 수 있습니다. --server를 빼면 프로젝트의 시도 기록에 적힙니다.')
        if not args.outcome:
            fail(u'시도에는 --outcome kept|dropped|open이 필요합니다.')
        note['outcome'] = args.outcome
        for key in ('result', 'reason'):
            value = line('--' + key, getattr(args, key), ${NOTE_FIELD_LIMIT})
            if value:
                note[key] = value
        if args.outcome == 'dropped' and 'reason' not in note:
            fail(u'버린 시도에는 --reason이 필요합니다.')
        if args.metric:
            if not args.evidence:
                fail(u'숫자 결과에는 --evidence 결과파일이 필요합니다.')
            if len(args.metric) > ${NOTE_METRICS_LIMIT}:
                fail(u'--metric은 ${NOTE_METRICS_LIMIT}개까지 적을 수 있습니다.')
            note['metrics'] = [metric(m) for m in args.metric]
    else:
        for key in ('outcome', 'result', 'reason', 'metric'):
            if getattr(args, key) is not None:
                fail(u'--%s은(는) 시도(add trial)에만 씁니다. 해 본 일이면 add trial로 적고, 사실이면 그 옵션을 빼고 내용에 함께 적으세요.' % key)
        topic = line('--topic', args.topic, ${NOTE_TOPIC_LIMIT})
        if topic:
            note['topic'] = topic
        if args.server:
            note['scope'] = 'server'
    if args.evidence:
        note['evidence'] = evidence(args.evidence)
    if args.disagrees:
        note['disagreesWith'] = entry_ids('--disagrees', args.disagrees, 'T' if args.kind == 'trial' else 'F', 5)
    index, found = open_project()
    hand_over(index, found, 'add', note)
    print(u'노트에 적었습니다. Harbor가 연결되면 다른 서버와 이 PC에도 보입니다.')


def post(args):
    body = re.sub('\r\n?', '\n', args.text)
    body = re.sub('^' + SPACE + '|' + SPACE + r'\Z', '', body)
    note = {'kind': 'post', 'text': required(u'내용', limited(u'내용', body, ${NOTE_POST_LIMIT}))}
    to = line('--to', args.to, ${NOTE_TO_LIMIT})
    if to:
        note['to'] = to
    if args.reply:
        note['replyTo'] = entry_ids('--reply', [args.reply], 'B', 1)[0]
    index, found = open_project()
    hand_over(index, found, 'add', note)
    print(u'게시판에 적었습니다.')


def work(args):
    index, found = open_project()
    if args.action == 'done':
        hand_over(index, found, 'done')
        print(u'하는 일 표시를 끝냈습니다.')
        return
    hand_over(index, found, 'work', {'text': required(u'하는 일', line(u'하는 일', args.text, ${NOTE_WORK_LIMIT}))})
    others = section(load(os.path.join(found, 'NOTES.md'), ''), KINDS['work'])
    print(others or u'## 지금 하는 일\n\n(없음)')


def result(args):
    note = {'title': required('title', line('title', args.title, ${DAY_TITLE_LIMIT})),
            'result': required('result', line('result', args.text, ${DAY_RESULT_LIMIT})),
            'outcome': args.outcome}
    if args.metric:
        if not args.evidence:
            fail(u'숫자에는 그 숫자가 있는 파일이 필요합니다: --evidence 결과파일')
        note['number'] = dict(metric(args.metric), evidence=evidence([args.evidence])[0])
    elif args.evidence:
        fail(u'--evidence는 --metric과 함께 씁니다.')
    index, found = open_project()
    hand_over(index, found, 'result', note)
    print(u'결과를 적었습니다. Harbor의 오늘 화면에 보입니다.')


def main():
    parser = argparse.ArgumentParser(prog='notes.py', description=u'Harbor 공용 노트')
    commands = parser.add_subparsers(dest='command')
    commands.required = True
    p = commands.add_parser('read')
    p.add_argument('section', nargs='?', default='all', choices=['all', 'goal', 'facts', 'trials', 'board', 'work', 'archive'])
    p.set_defaults(run=read)
    p = commands.add_parser('search')
    p.add_argument('words', nargs='+')
    p.set_defaults(run=search)
    p = commands.add_parser('add')
    p.add_argument('kind', choices=['fact', 'trial'])
    p.add_argument('text')
    p.add_argument('--topic')
    p.add_argument('--outcome', choices=['kept', 'dropped', 'open'])
    p.add_argument('--result')
    p.add_argument('--reason')
    p.add_argument('--metric', action='append')
    p.add_argument('--evidence', action='append')
    p.add_argument('--disagrees', action='append')
    p.add_argument('--server', action='store_true', help=u'이 서버에만 맞는 사실')
    p.set_defaults(run=add)
    p = commands.add_parser('post')
    p.add_argument('text')
    p.add_argument('--to')
    p.add_argument('--reply')
    p.set_defaults(run=post)
    p = commands.add_parser('work')
    p.add_argument('action', choices=['start', 'done'])
    p.add_argument('text', nargs='?')
    p.set_defaults(run=work)
    p = commands.add_parser('result', help=u'끝난 일의 결과 한 줄')
    p.add_argument('title')
    p.add_argument('text')
    p.add_argument('--outcome', choices=[${dayOutcomes.map((o) => `'${o}'`).join(", ")}], default='done')
    p.add_argument('--metric')
    p.add_argument('--evidence')
    p.set_defaults(run=result)
    args = parser.parse_args([text(a) for a in sys.argv[1:]])
    args.run(args)


if __name__ == '__main__':
    for name in ('stdout', 'stderr'):
        stream = getattr(sys, name)
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8', errors='replace')
        else:
            setattr(sys, name, io.TextIOWrapper(stream.detach(), encoding='utf-8', errors='replace', line_buffering=True))
    try:
        main()
        sys.stdout.flush()
    except BrokenPipeError:
        # "| head" stopped reading.
        os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
    except OSError as error:
        fail(u'노트를 다루지 못했습니다: %s' % error)
`;

/** Comes before the answer of an exchange: a login script can print first. */
export const noteReplyMarker = "\nHARBOR-NOTES:";

/** Runs on the server for each exchange: writes changed files, removes what
 * Harbor confirmed, and answers with the waiting lines of the servers named
 * in `mine`, itself first; another Harbor may use the same account. It only
 * ever touches ~/.harbor, and only when that is the user's own real folder. */
export const noteExchange = String.raw`import hashlib, json, os, re, stat, sys, tempfile
home = os.path.expanduser('~')
base = os.path.join(home, '.harbor')
root = os.path.join(base, 'notes')
inbox = os.path.join(root, 'inbox')
data = json.loads(sys.stdin.buffer.read().decode('utf-8'))
def folder_at(path):
    try:
        os.mkdir(path, 0o700)
    except FileExistsError:
        pass
for folder in (base, root, inbox):
    folder_at(folder)
    if os.path.islink(folder) or not os.path.isdir(folder) or os.stat(folder).st_uid != os.getuid():
        sys.exit('~/.harbor is not a plain folder of this account')
def answer(found, **fields):
    sys.stdout.write('${noteReplyMarker.replace("\n", "\\n")}{"inbox":[' + ','.join(found) + '],' + json.dumps(fields)[1:] + '\n')
def unlink(path):
    try:
        os.unlink(path)
        return True
    except OSError:
        return False
# An exchange Harbor gave up on can still run here after a later one. It has
# the lower number then, and must not bring old files back.
def mark(key):
    return os.path.join(root, 'index-%s.last' % key)
def last():
    try:
        with open(mark(data['mine'][0])) as f:
            return int(f.read())
    except (OSError, ValueError):
        return 0
def put(path, text, mode):
    folder = os.path.dirname(path)
    folder_at(folder)
    fd, temp = tempfile.mkstemp(dir=folder, prefix='.new-')
    try:
        # Half an emoji in a text must not stop the exchange.
        with os.fdopen(fd, 'w', encoding='utf-8', errors='replace', newline='\n') as f:
            f.write(text)
        os.chmod(temp, mode)
        if last() > data['number']:
            raise RuntimeError('a later exchange has begun')
        os.replace(temp, path)
    except Exception:
        unlink(temp)
        raise
if last() >= data['number']:
    answer([], last=last())
    sys.exit()
try:
    for key in data['mine']:
        put(mark(key), str(data['number']), 0o600)
except OSError:
    # A full disk can still hand its lines over.
    pass
FILE = re.compile(r'^(?:notes\.py|notes/index-([0-9a-f]{10})\.json|notes/([a-z0-9]{10})/(?:NOTES|ARCHIVE)\.md)\Z')
def target(name):
    if not FILE.match(name):
        sys.exit('unexpected file name')
    return os.path.join(base, *name.split('/'))
def later():
    """Whether a newer Harbor, on another computer, put its script here: two of
    them must not go on replacing each other's."""
    try:
        with open(target('notes.py'), 'rb') as f:
            found = re.search(rb"^HARBOR = '(\d+)\.(\d+)\.(\d+)'$", f.read(2000), re.M)
    except OSError:
        return False
    return bool(found) and [int(n) for n in found.groups()] > data['version']
for name, text in data.get('files', {}).items():
    if name == 'notes.py' and later():
        continue
    # The copies are read only, so nobody edits one by mistake.
    put(target(name), text, 0o700 if name == 'notes.py' else 0o400)
ID = re.compile(r'^[a-z0-9-]{8,64}\Z')
for item in data.get('done', []):
    if ID.match(item):
        unlink(os.path.join(inbox, item + '.json'))
def mentioned(word, folder, but=''):
    """Whether a file here has this id in it. One that cannot be read may."""
    for name in os.listdir(folder):
        path = os.path.join(folder, name)
        if name.endswith('.json') and name != but and os.path.isfile(path):
            try:
                with open(path, 'rb') as f:
                    if word.encode() in f.read():
                        return True
            except FileNotFoundError:
                pass
            except OSError:
                return True
    return False
own = 'index-%s.json' % data['mine'][0]
removed = []
# Indexes go first: a project stays while another one names it, as servers of
# Harbor, or two Harbors, can share this folder. The index of a deleted server
# stays until its lines are in.
for name in sorted(data.get('remove', []), key=lambda name: name.count('/')):
    path = target(name)
    key, project = FILE.match(name).groups()
    if project and mentioned(project, root, own) or key and mentioned(key, inbox):
        continue
    if unlink(path):
        removed.append(name)
    if project:
        try:
            os.rmdir(os.path.dirname(path))
        except OSError:
            pass
def deep(value):
    layer = [value]
    for _ in range(20):
        layer = [x for v in layer if isinstance(v, (dict, list)) for x in (v.values() if isinstance(v, dict) else v)]
    return bool(layer)
def waiting(name):
    """The line in one file as JSON, or None when it is not for this Harbor or
    cannot be read this time: then it stays for the next."""
    path = os.path.join(inbox, name + '.json')
    try:
        if not stat.S_ISREG(os.lstat(path).st_mode):
            return None
        with open(path, 'rb') as f:
            raw = f.read(65537)
    except OSError:
        return None
    text = raw.decode('utf-8', 'replace')
    try:
        item = json.loads(text) if len(raw) <= 65536 else None
        if isinstance(item, dict) and not deep(item):
            host = item.get('host')
            if host and isinstance(host, str) and host not in data.get('mine', []):
                return None
            if item.get('project') in data.get('hold', []):
                return None
            item['id'] = name
            return json.dumps(item, allow_nan=False)
    except (ValueError, RecursionError):
        pass
    return json.dumps({'id': name, 'broken': text[:4000]})
found, size, more = [], 0, False
skip = set(data.get('skip', []))
for name in sorted(os.listdir(inbox)):
    if not name.endswith('.json') or not ID.match(name[:-5]) or name[:-5] in skip:
        continue
    item = waiting(name[:-5])
    if item is None:
        continue
    if len(found) >= 100 or (found and size + len(item) > 400000):
        more = True
        break
    found.append(item)
    size += len(item)
def intact(name, content):
    if name == 'notes.py' and later():
        return True
    try:
        with open(target(name), 'rb') as f:
            return hashlib.sha256(f.read()).hexdigest().startswith(content)
    except OSError:
        return False
missing = [name for name, content in data.get('expect', {}).items() if not intact(name, content)]
indexes = [m.group(1) for m in (FILE.match('notes/' + name) for name in os.listdir(root)) if m and m.group(1)]
answer(found, missing=missing, removed=removed, more=more, indexes=indexes)
`;
