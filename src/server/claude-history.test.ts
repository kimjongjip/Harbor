import test from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeHistory, parseClaudeHistory, type ClaudeHistoryReader } from './claude-history.js';
import type { HostConfig } from '../shared/types.js';
const host = { id: 'fixture', kind: 'local' } as HostConfig;
const jsonl = (rows: any[]) => rows.map(r => JSON.stringify(r)).join('\n');

test('saved conversation keeps earlier messages across compaction and resumed rendering', () => {
  const detail = parseClaudeHistory('fixture', 'native-session', jsonl([
    { type: 'user', uuid: 'old-user', message: { content: 'Earlier question' } },
    { type: 'assistant', uuid: 'old-answer', message: { content: 'Earlier answer' } },
    { type: 'system', subtype: 'compact_boundary' },
    { type: 'user', uuid: 'summary', isCompactSummary: true, message: { content: 'Continuation summary' } },
    { type: 'assistant', uuid: 'latest-answer', message: { content: 'Latest answer' } },
  ]), 42);
  assert.ok(detail.items.some(item => item.id === 'old-user' && item.text === 'Earlier question'));
  assert.ok(detail.items.some(item => item.id === 'old-answer' && item.text === 'Earlier answer'));
  assert.ok(detail.items.some(item => item.id === 'latest-answer' && item.text === 'Latest answer'));
});
test('Claude metadata and visible text exclude tools, meta, sidechain and thinking', () => {
  const detail = parseClaudeHistory('h', 'id', jsonl([
    { type: 'user', uuid: 'u', cwd: '/project', message: { content: [{ type: 'text', text: '질문' }, { type: 'image' }] } },
    { type: 'assistant', uuid: 'a', message: { content: [{ type: 'thinking', thinking: 'private' }, { type: 'tool_use', name: 'Bash' }, { type: 'text', text: '답변' }] } },
    { type: 'user', isMeta: true, message: { content: 'meta' } },
    { type: 'assistant', isSidechain: true, message: { content: 'subagent' } },
    { type: 'custom-title', customTitle: '제목' },
  ]) + '\n{"partial":', 42);
  assert.equal(detail.thread.title, '제목'); assert.equal(detail.thread.cwd, '/project');
  assert.deepEqual(detail.items.map(i => i.text), ['질문', '답변']); assert.equal(detail.items[0].imageCount, 1);
});

test('Claude progress notes stored as thinking "updates" show as mid-turn reports; private thinking stays hidden', () => {
  const at = (n: number) => new Date(Date.UTC(2026, 11, 11, 0, 0, n)).toISOString();
  const update = (uuid: string, parentUuid: string, thinking: string, stop: string, n: number) =>
    ({ type: 'assistant', uuid, parentUuid, timestamp: at(n), thinkingDisplay: 'updates', message: { role: 'assistant', stop_reason: stop, content: [{ type: 'thinking', thinking, signature: 'sig' }] } });
  for (const includeActivity of [false, true]) {
    const detail = parseClaudeHistory('h', 'id', jsonl([
      { type: 'user', uuid: 'u', timestamp: at(0), message: { role: 'user', content: '빌드 확인해줘' } },
      update('n1', 'u', '빌드 기록을 먼저 확인하겠습니다.\n\n', 'tool_use', 1),
      update('hidden', 'n1', '', 'tool_use', 2),
      { type: 'assistant', uuid: 't', parentUuid: 'hidden', timestamp: at(3), thinkingDisplay: 'updates', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm run build' } }] } },
      { type: 'user', uuid: 'r', parentUuid: 't', timestamp: at(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] } },
      { type: 'assistant', uuid: 'private', parentUuid: 'r', timestamp: at(5), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'private reasoning', signature: 'sig' }] } },
      update('n2', 'private', '결과를 정리하고 있습니다.', 'end_turn', 6),
      { type: 'assistant', uuid: 'final', parentUuid: 'n2', timestamp: at(7), thinkingDisplay: 'updates', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '빌드는 성공했습니다.' }] } },
    ]), 42, { includeActivity });
    const shown = detail.items.filter(i => i.kind === 'user' || i.kind === 'assistant');
    assert.deepEqual(shown.map(i => [i.text, i.phase]), [
      ['빌드 확인해줘', undefined],
      ['빌드 기록을 먼저 확인하겠습니다.', 'commentary'],
      ['결과를 정리하고 있습니다.', 'commentary'],
      ['빌드는 성공했습니다.', 'final_answer'],
    ]);
    assert.ok(!JSON.stringify(detail).includes('private reasoning'));
    assert.ok(shown.every(i => i.turnStatus === 'completed'), JSON.stringify(shown.map(i => i.turnStatus)));
  }
});
/** As Claude stores what is sent to it while it works. */
const queued = (uuid: string, parentUuid: string, prompt: unknown, more: object = { origin: { kind: 'human' }, humanTurn: true }) =>
  ({ type: 'attachment', uuid, parentUuid, attachment: { type: 'queued_command', prompt, commandMode: 'prompt', source_uuid: `${uuid}-source`, ...more } });
const workWithMore = [
  { type: 'user', uuid: 'u', message: { role: 'user', content: '표를 만들어줘' } },
  { type: 'assistant', uuid: 't1', parentUuid: 'u', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'one', name: 'Bash', input: { command: 'make table' } }] } },
  { type: 'user', uuid: 'r1', parentUuid: 't1', message: { content: [{ type: 'tool_result', tool_use_id: 'one', content: 'ok' }] } },
  { type: 'attachment', uuid: 'h', parentUuid: 'r1', attachment: { type: 'hook_success', content: '' } },
  queued('q1', 'h', '색은 빼줘'),
  queued('q2', 'q1', [{ type: 'text', text: '이 그림처럼' }, { type: 'image', source: { type: 'base64', data: 'QUJD' } }]),
  queued('note', 'q2', '<task-notification><summary>끝난 작업</summary></task-notification>', { commandMode: 'task-notification', origin: { kind: 'task-notification' } }),
  queued('peer', 'note', '<agent-message from="x">다른 AI의 말</agent-message>', { origin: { kind: 'peer' }, isMeta: true }),
  { type: 'assistant', uuid: 't2', parentUuid: 'peer', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'two', name: 'Bash', input: { command: 'make plain' } }] } },
  { type: 'user', uuid: 'r2', parentUuid: 't2', message: { content: [{ type: 'tool_result', tool_use_id: 'two', content: 'ok' }] } },
  { type: 'assistant', uuid: 'final', parentUuid: 'r2', message: { stop_reason: 'end_turn', content: '표를 색 없이 만들었습니다.' } },
];
test('what the user sends while Claude works stands in its place, in the turn that was running', () => {
  const detail = parseClaudeHistory('h', 'id', jsonl(workWithMore), 1, { includeActivity: true });
  assert.deepEqual(detail.items.map(({ kind, text, midTurn, imageCount }) => [kind, text, !!midTurn, imageCount]), [
    ['user', '표를 만들어줘', false, 0],
    ['user', '색은 빼줘', true, 0],
    ['user', '이 그림처럼', true, 1],
    ['assistant', '표를 색 없이 만들었습니다.', false, 0],
  ]);
  assert.deepEqual(detail.timeline!.map(item => item.id), ['u', 't1:tool:0', 'r1:result:0', 'q1-source', 'q2-source', 't2:tool:0', 'r2:result:0', 'final']);
  assert.deepEqual([...new Set(detail.timeline!.map(item => item.turnId))], ['claude-user:u']);
  assert.ok(detail.timeline!.every(item => item.turnStatus === 'completed'));
  assert.equal(detail.thread.preview, '표를 만들어줘');
  assert.doesNotMatch(JSON.stringify(detail), /QUJD|끝난 작업|다른 AI의 말/);
  // An older Claude does not say who sent it.
  const old = parseClaudeHistory('h', 'id', jsonl([workWithMore[0], queued('q', 'u', '파일로도 저장해줘', {}), queued('n', 'q', '<task-notification><summary>끝난 작업</summary></task-notification>', {})]), 1);
  assert.deepEqual(old.items.map(item => item.text), ['표를 만들어줘', '파일로도 저장해줘']);
  const command = { type: 'user', uuid: 'c', message: { content: '<command-name>/review</command-name><command-args></command-args>' } };
  const notice = queued('n', 'c', '<task-notification><summary>끝난 작업</summary></task-notification>', {});
  assert.equal(parseClaudeHistory('h', 'id', jsonl([command, notice]), 1).thread.title, '/review', 'a notice names no conversation');
  // Copies for a subagent, and what was only waiting or taken back, are not messages.
  const none = parseClaudeHistory('h', 'id', jsonl([
    workWithMore[0],
    queued('copy', 'u', '하위 에이전트에게', { commandMode: undefined, origin: { kind: 'unclassified' }, isMeta: undefined }),
    { ...queued('side', 'u', '곁가지'), isSidechain: true },
    { type: 'queue-operation', operation: 'enqueue', content: '보내려던 말' },
    { type: 'queue-operation', operation: 'popAll' },
  ]), 1);
  assert.deepEqual(none.items.map(item => item.text), ['표를 만들어줘']);
});
test('what the user says in a dialog of Claude is a message of theirs, below the tool that asked', () => {
  const call = (uuid: string, name = 'AskUserQuestion') => ({ type: 'assistant', uuid, message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: uuid, name, input: {} }] } });
  const result = (uuid: string, of: string, content: string, toolUseResult: unknown, more: object[] = [], is_error = false) =>
    ({ type: 'user', uuid, parentUuid: of, toolUseResult, message: { content: [{ type: 'tool_result', tool_use_id: of, content, is_error }, ...more] } });
  const answered = (answers: object, more: object = {}) => ({ questions: [], answers, annotations: {}, ...more });
  const refusal = (more: string) => `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). ${more}`;
  const read = (...rows: object[]) => parseClaudeHistory('h', 'id', jsonl([workWithMore[0], ...rows]), 1, { includeActivity: true });
  const said = (...rows: object[]) => read(...rows).items.slice(1).map(({ text, midTurn, dialog }) => [text, midTurn, dialog]);

  const detail = read(call('a'), result('ra', 'a', 'The user answered: …', answered({ '어떤 색으로 할까요?': '파란색으로 해줘' })),
    call('b', 'Bash'), result('rb', 'b', 'ok', {}, [{ type: 'text', text: '그 대신 표로 해줘' }]));
  assert.deepEqual(detail.timeline!.map(({ id }) => id), ['u', 'a:tool:0', 'ra:result:0', 'ra:said', 'b:tool:0', 'rb:result:0', 'rb']);
  assert.deepEqual(detail.items.slice(1).map(({ text, midTurn, dialog }) => [text, midTurn, dialog]), [
    ['Re: 어떤 색으로 할까요?\n\n파란색으로 해줘', true, true],
    // Claude prints these words like any prompt.
    ['그 대신 표로 해줘', true, undefined],
  ]);
  assert.ok(detail.items.every(({ turnId }) => turnId === 'claude-user:u'));

  const several = answered({ '색은?': '파란색, 회색', '크기는?': '작게', '글꼴은?': '건너뜀' },
    { annotations: { '크기는?': { notes: '표가 한 화면에 들어오게' }, '글꼴은?': { unanswered: 'skipped' } }, response: '나머지는 알아서 해줘' });
  assert.deepEqual(said(call('c'), result('rc', 'c', 'Your questions have been answered: …', several)), [
    ['Re: 색은?\n\n파란색, 회색\n\nRe: 크기는?\n\n작게\n표가 한 화면에 들어오게\n\n나머지는 알아서 해줘', true, true],
  ]);
  // Nobody was there to answer.
  assert.deepEqual(said(call('d'), result('rd', 'd', 'ok', answered({ '색은?': '파란색' }, { afkTimeoutMs: 60000 }))), []);

  const words = refusal('To tell you how to proceed, the user said:\n설치하지 말고\n있는 것을 써줘');
  assert.deepEqual(said(call('e', 'Bash'), result('re', 'e', words, `Error: ${words}`, [], true)), [['설치하지 말고\n있는 것을 써줘', true, true]]);
  assert.deepEqual(said(call('f', 'Bash'), result('rf', 'f', refusal('STOP what you are doing and wait for the user to tell you how to proceed.'), 'User rejected tool use', [], true)), []);
  // A command that failed can print the same words.
  assert.deepEqual(said(call('g', 'Bash'), result('rg', 'g', 'Exit code 1\nthe user said:\n아무 말', 'Error', [], true)), []);
  // A notice beside a result is no message either.
  const notice = { type: 'text', text: '<task-notification><summary>끝난 작업</summary></task-notification>' };
  assert.equal(read(call('n', 'Bash'), result('rn', 'n', 'ok', {}, [notice])).items.at(-1)!.origin, 'notification');
});
test('the page the app reads has the messages sent during work, once, wherever it begins', async () => {
  const rows = [
    ...workWithMore.slice(0, 4).map((row, n) => ({ ...row, timestamp: new Date(1000 * n).toISOString() })),
    // Sent before the step above it ended: its place is that in the file.
    ...workWithMore.slice(4, -1).map((row) => ({ ...row, timestamp: new Date(1500).toISOString() })),
    ...Array.from({ length: 60 }, (_, n) => ({ type: 'assistant', uuid: `w${n}`, parentUuid: n ? `w${n - 1}` : 'r2', message: { stop_reason: 'tool_use', content: `진행 ${n}` } })),
    // Stopped just as it was taken in: Claude asks it again, as a new message.
    queued('late', 'w59', '여기서 멈추고 다시'),
    { type: 'user', uuid: 'late-source', message: { role: 'user', content: '여기서 멈추고 다시' } },
    { type: 'assistant', uuid: 'end', parentUuid: 'late-source', message: { stop_reason: 'end_turn', content: '다시 했습니다' } },
  ];
  const text = jsonl(rows);
  const reader: ClaudeHistoryReader = {
    root: '/claude/projects', join: (...parts) => parts.join('/'),
    async entries(dir) { return dir === '/claude/projects' ? [{ name: 'p', directory: true, size: 0, modified: 0 }] : [{ name: 'id.jsonl', directory: false, size: Buffer.byteLength(text), modified: 1 }]; },
    async read(_file, start, length) { return Buffer.from(text).subarray(start, start + length).toString(); },
    close() {},
  };
  const history = new ClaudeHistory(async () => reader);
  const newest = await history.read(host, undefined, 'id', undefined, { includeActivity: true, times: true });
  const older = await history.read(host, undefined, 'id', newest.nextCursor!, { includeActivity: true, times: true });
  assert.equal(older.nextCursor, null);
  const all = [...older.timeline!, ...newest.timeline!];
  assert.deepEqual(all.filter(item => item.kind === 'user').map(item => [item.text, !!item.midTurn]), [
    ['표를 만들어줘', false], ['색은 빼줘', true], ['이 그림처럼', true], ['여기서 멈추고 다시', false],
  ]);
  assert.equal(new Set(all.map(item => `${item.kind}:${item.id}`)).size, all.length);
  assert.ok(newest.timeline![0].turnId === undefined, 'a page that begins inside a turn does not know it');
  assert.equal(all.find(item => item.id === 'q1-source')!.at, 1500);
  assert.deepEqual(parseClaudeHistory('h', 'id', text, 1).items.filter(item => item.kind === 'user').map(item => item.id), ['u', 'q1-source', 'q2-source', 'late-source']);
  // Read before Claude stored it again, or on another page than its second
  // copy, it has the same id: whoever merges the two keeps one.
  const early = parseClaudeHistory('h', 'id', jsonl(rows.slice(0, -2)), 1).items.at(-1)!;
  assert.deepEqual([early.id, early.text, early.midTurn], ['late-source', '여기서 멈추고 다시', true]);
});
test('what was sent and is not read yet comes with the newest page, as long as it waits', async () => {
  const rows: any[] = [{ type: 'user', uuid: 'u', message: { role: 'user', content: '표를 만들어줘' } }];
  const reader: ClaudeHistoryReader = {
    root: '/claude/projects', join: (...parts) => parts.join('/'),
    async entries(dir) { return dir === '/claude/projects' ? [{ name: 'p', directory: true, size: 0, modified: 0 }] : [{ name: 'id.jsonl', directory: false, size: Buffer.byteLength(jsonl(rows)), modified: rows.length }]; },
    async read(_file, start, length) { return Buffer.from(jsonl(rows)).subarray(start, start + length).toString(); },
    close() {},
  };
  const note = (operation: string, content?: string) => ({ type: 'queue-operation', operation, sessionId: 'id', ...(content ? { content } : {}) });
  const after = async (...more: any[]) => {
    rows.push(...more);
    return (await new ClaudeHistory(async () => reader).read(host, undefined, 'id')).waiting;
  };
  const notice = '<task-notification><summary>끝난 작업</summary></task-notification>';
  assert.equal(await after(), undefined);
  assert.deepEqual(
    await after(note('enqueue', '색은 빼줘'), note('enqueue', notice), note('enqueue', '<agent-message from="x">다른 AI의 말</agent-message>'), note('enqueue', '/compact'), note('enqueue', '계속해줘'), note('enqueue', '<pasted_content id="1">\n붙인 글\n</pasted_content>'), note('enqueue', '계속해줘')),
    ['색은 빼줘', '계속해줘', '붙인 글', '계속해줘'],
  );
  // Taken into the running turn, one of two with the same words too.
  assert.deepEqual(await after(note('remove', '색은 빼줘'), note('remove', notice), queued('q1', 'u', '색은 빼줘'), note('remove', '계속해줘'), queued('q2', 'q1', '계속해줘')), ['붙인 글', '계속해줘']);
  // An older Claude names no text. A command that runs first leaves the rest waiting.
  assert.deepEqual(await after(note('remove'), { type: 'user', uuid: 'c', message: { content: '<command-name>/compact</command-name>' } }), ['계속해줘']);
  assert.equal(await after(note('popAll')), undefined, 'taken back into the input box');
  assert.deepEqual(await after(note('enqueue', '하나'), note('enqueue', '둘'), note('popOne')), ['하나']);
  assert.equal(await after(note('dequeue'), { type: 'user', uuid: 'v', message: { content: '하나' } }), undefined);
  // Claude was closed while it waited: the next message tells that it does not any more.
  assert.deepEqual(await after(note('enqueue', '잃은 말')), ['잃은 말']);
  assert.equal(await after({ type: 'user', uuid: 'w', message: { content: '새 말' } }), undefined);
});
test('IDE channel user prompts survive meta filtering without displaying their internal envelope', () => {
  const prompt = 'Question "quoted"\nC:\\fixture\\path';
  const envelope = { sender: { kind: 'user' }, userInput: { version: 1, requestId: 'fixture-request-1' }, text: prompt };
  const detail = parseClaudeHistory('fixture', 'native-session', jsonl([
    { type: 'user', uuid: 'channel-message', isMeta: true, message: { content: [{ type: 'text', text: `<channel source="harbor">${JSON.stringify(envelope)}</channel>` }] } },
    queued('while-working', 'channel-message', `<channel source="harbor">${JSON.stringify({ ...envelope, userInput: { version: 1, requestId: 'fixture-request-2' }, text: '하나 더' })}</channel>`, { origin: { kind: 'channel' }, isMeta: true }),
    { type: 'user', uuid: 'peer-note', isMeta: true, message: { content: JSON.stringify({ sender: { kind: 'terminal' }, text: 'Peer note' }) } },
    { type: 'user', uuid: 'invalid-marker', isMeta: true, message: { content: JSON.stringify({ ...envelope, sender: { kind: 'terminal' } }) } },
    { type: 'assistant', uuid: 'normal-answer', message: { content: 'Normal answer' } },
  ]), 1);
  assert.deepEqual(detail.items.map(item => ({ id: item.id, text: item.text })), [
    { id: 'harbor-ide-user:fixture-request-1', text: prompt },
    { id: 'harbor-ide-user:fixture-request-2', text: '하나 더' },
    { id: 'normal-answer', text: 'Normal answer' },
  ]);
  assert.equal(detail.thread.title, prompt);
});
function fixture() {
  let closed = 0;
  const data: Record<string, string> = {};
  for (let i = 0; i < 55; i++) data[`/claude/projects/p/session-${i}.jsonl`] = jsonl(Array.from({ length: 61 }, (_, n) => ({ type: n % 2 ? 'assistant' : 'user', uuid: `${i}-${n}`, cwd: '/project', message: { content: `Question ${i} message ${n}` } })));
  data['/claude/projects/p/agent-hidden.jsonl'] = jsonl([{ type: 'user', isSidechain: true, message: { content: 'hidden' } }]);
  const reader: ClaudeHistoryReader = {
    root: '/claude/projects', join: (...parts) => parts.join('/'),
    async entries(dir) { if (dir === '/claude/projects') return [{ name: 'p', directory: true, size: 0, modified: 0 }]; return Object.entries(data).map(([name, text], i) => ({ name: name.split('/').at(-1)!, directory: false, size: Buffer.byteLength(text), modified: i })); },
    async read(file, start, length) { return Buffer.from(data[file]).subarray(start, start + length).toString(); },
    close() { closed++; },
  };
  return { history: new ClaudeHistory(async () => reader), closed: () => closed };
}
test('Claude lists across project and paginates/searches, excluding subagent sessions', async () => {
  const f = fixture(); const first = await f.history.list(host); assert.equal(first.data.length, 50); assert.equal(first.nextCursor, '50');
  const last = await f.history.list(host, undefined, { cursor: first.nextCursor! }); assert.equal(last.data.length, 5); assert.equal(last.nextCursor, null);
  const searched = await f.history.list(host, undefined, { search: 'Question 54' }); assert.equal(searched.data.length, 1); assert.equal(searched.data[0].id, 'session-54'); assert.equal(f.closed(), 3);
  await assert.rejects(f.history.list(host, undefined, { archived: true }), /보관함/);
});
test('Claude detail pages newest messages first as chronologically ordered batches and validates id', async () => {
  const f = fixture(); const first = await f.history.read(host, undefined, 'session-1'); assert.equal(first.items.length, 50); assert.equal(first.items[0].id, '1-11');
  const second = await f.history.read(host, undefined, 'session-1', first.nextCursor!); assert.equal(second.items.length, 11); assert.equal(second.nextCursor, null);
  await assert.rejects(f.history.read(host, undefined, '../secret'), /ID/);
  assert.equal((await f.history.summary(host, undefined, 'session-1')).cwd, '/project');
});

test('live Claude detail reads appended and replaced JSONL without rescanning its cached catalog', async () => {
  let contents = Buffer.from(jsonl([{ type: 'user', uuid: 'u1', message: { content: 'Original question' } }]));
  let modified = 1, entries = 0, stats = 0;
  const reads: number[] = [];
  let statOverride: { directory: boolean; size: number; modified: number } | undefined;
  const reader: ClaudeHistoryReader = {
    root: '/claude/projects', join: (...parts) => parts.join('/'),
    async entries(directory) {
      entries++;
      return directory === this.root
        ? [{ name: 'project', directory: true, size: 0, modified: 0 }]
        : [{ name: 'live.jsonl', directory: false, size: contents.length, modified }];
    },
    async stat(file) {
      assert.equal(file, '/claude/projects/project/live.jsonl');
      stats++;
      return statOverride || { directory: false, size: contents.length, modified };
    },
    async read(_file, start, length) { reads.push(length); return contents.subarray(start, start + length).toString('utf8'); },
    close() {},
  };
  const history = new ClaudeHistory(async () => reader);
  try {
    await history.list(host);
    assert.equal(entries, 2);
    const originalSize = contents.length;
    contents = Buffer.concat([contents, Buffer.from('\n' + jsonl([{ type: 'assistant', uuid: 'a1', message: { content: 'New answer 한글' } }]))]);
    modified = 2;
    const appended = await history.read(host, undefined, 'live');
    assert.deepEqual(appended.items.map(item => item.text), ['Original question', 'New answer 한글']);
    assert.equal(appended.thread.updatedAt, 2);
    assert.ok(reads.some(length => length > originalSize));
    assert.ok(reads.includes(contents.length));

    contents = Buffer.from(jsonl([{ type: 'user', uuid: 'replacement', message: { content: 'Replaced' } }]));
    modified = 3;
    const replaced = await history.read(host, undefined, 'live');
    assert.deepEqual(replaced.items.map(item => item.text), ['Replaced']);
    assert.equal(replaced.thread.updatedAt, 3);
    assert.ok(reads.includes(contents.length));

    const pendingRecord = jsonl([{ type: 'assistant', uuid: 'next', message: { content: 'Completed after refresh' } }]);
    contents = Buffer.concat([contents, Buffer.from('\n' + pendingRecord.slice(0, -1))]);
    assert.deepEqual((await history.read(host, undefined, 'live')).items.map(item => item.text), ['Replaced']);
    contents = Buffer.concat([contents, Buffer.from(pendingRecord.slice(-1))]);
    assert.deepEqual((await history.read(host, undefined, 'live')).items.map(item => item.text), ['Replaced', 'Completed after refresh']);
    assert.equal(stats, 8);
    assert.equal(entries, 2, 'refresh must not enumerate all projects again');

    const readCount = reads.length;
    statOverride = { directory: true, size: 1, modified: 4 };
    await assert.rejects(history.read(host, undefined, 'live'), /파일을 읽을 수 없습니다/);
    statOverride = { directory: false, size: -1, modified: 4 };
    await assert.rejects(history.read(host, undefined, 'live'), /파일을 읽을 수 없습니다/);
    assert.equal(reads.length, readCount, 'invalid files must not be allocated/read');
    assert.equal(entries, 2);
  } finally { history.shutdown(); }
});

test('actual local reader honors CLAUDE_CONFIG_DIR in an isolated temporary folder', async () => {
  const fs = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'harbor-claude-history-')); const old = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = root; await fs.mkdir(path.join(root, 'projects', 'fixture'), { recursive: true });
    await fs.writeFile(path.join(root, 'projects', 'fixture', 'local-fixture.jsonl'), jsonl([{ type: 'user', cwd: '/fixture', message: { content: 'synthetic question' } }]));
    const history = new ClaudeHistory(); const page = await history.list(host); assert.equal(page.data.length, 1); assert.equal(page.data[0].provider, 'claude');
    assert.equal((await history.read(host, undefined, 'local-fixture')).items[0].text, 'synthetic question');
    await fs.appendFile(path.join(root, 'projects', 'fixture', 'local-fixture.jsonl'), '\n' + jsonl([{ type: 'assistant', message: { content: 'synthetic live answer' } }]));
    assert.deepEqual((await history.read(host, undefined, 'local-fixture')).items.map(item => item.text), ['synthetic question', 'synthetic live answer']);
    await fs.writeFile(path.join(root, 'projects', 'fixture', 'local-fixture.jsonl'), jsonl([{ type: 'user', message: { content: 'reset' } }]));
    assert.deepEqual((await history.read(host, undefined, 'local-fixture')).items.map(item => item.text), ['reset']);
    history.shutdown();
    await assert.rejects(history.list(host), /closed/);
  } finally {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = old;
    const resolved = path.resolve(root); assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)); assert.ok(path.basename(resolved).startsWith('harbor-claude-history-')); await fs.rm(resolved, { recursive: true, force: true });
  }
});

test('SSH reader contract receives host and password, and closes cancelled active connections', async () => {
  let closeCount = 0; let unblock!: () => void;
  const reader: ClaudeHistoryReader = { root: '/custom/projects', join: (...parts) => parts.join('/'), entries: async () => { await new Promise<void>(resolve => { unblock = resolve; }); return []; }, read: async () => '', close: () => { closeCount++; unblock?.(); } };
  const remote = { ...host, id: 'remote-fixture', kind: 'ssh' } as HostConfig;
  const history = new ClaudeHistory(async (h, password) => { assert.equal(h, remote); assert.equal(password, 'fixture-only'); return reader; });
  const pending = history.list(remote, 'fixture-only'); await new Promise(resolve => setImmediate(resolve)); history.close(remote.id); await pending;
  assert.ok(closeCount >= 1); history.shutdown(); await assert.rejects(history.list(remote), /closed/);
});

test('malformed primitive records and other session records are skipped; repeated message UUID uses latest snapshot', () => {
  const detail = parseClaudeHistory('h', 'id', jsonl([null, 3, 'text', [], { type: 'user', sessionId: 'other', message: { content: 'wrong session' } }, { type: 'assistant', uuid: 'a', sessionId: 'id', message: { content: 'partial' } }, { type: 'assistant', uuid: 'a', sessionId: 'id', message: { content: 'complete' } }]), 1);
  assert.deepEqual(detail.items.map(i => i.text), ['complete']);
});

test('Claude resume titles prefer named sessions and AI titles before summaries and command wrappers', () => {
  const rows = [
    { type: 'user', sessionId: 'id', message: { content: '<command-name>/help</command-name><command-message>help</command-message><command-args></command-args>' } },
    { type: 'summary', sessionId: 'id', summary: 'Previous summary' },
    { type: 'ai-title', sessionId: 'id', aiTitle: '이전 자동 제목' },
    { type: 'ai-title', sessionId: 'id', aiTitle: '  서버 대화\n기록 수정  ' },
    { type: 'ai-title', sessionId: 'other', aiTitle: 'Wrong session title' },
    { type: 'custom-title', sessionId: 'id', isSidechain: true, customTitle: 'Wrong subagent title' },
  ];
  const parse = () => parseClaudeHistory('h', 'id', jsonl(rows), 1).thread;
  assert.equal(parse().title, '서버 대화 기록 수정');
  rows.push({ type: 'custom-title', sessionId: 'id', customTitle: '내가 정한 이름' } as any);
  assert.equal(parse().title, '내가 정한 이름');
  rows.push({ type: 'agent-name', sessionId: 'id', agentName: '리뷰 세션' } as any);
  assert.equal(parse().title, '리뷰 세션');
});

test('Claude fallback titles and previews skip local commands and preserve the original transcript', () => {
  const command = '<command-name>/resume</command-name><command-message>resume</command-message><command-args></command-args>';
  const rows = [
    { type: 'user', message: { content: '<local-command-caveat>Internal command note</local-command-caveat>' } },
    { type: 'user', message: { content: command } },
    { type: 'user', message: { content: '<local-command-stdout>Command output</local-command-stdout>' } },
    { type: 'user', isCompactSummary: true, message: { content: 'Compacted context' } },
    { type: 'user', message: { content: '컴파일 오류를 수정해줘' } },
  ];
  const detail = parseClaudeHistory('h', 'id', jsonl(rows), 1);
  assert.equal(detail.thread.title, '컴파일 오류를 수정해줘');
  assert.equal(detail.thread.preview, '컴파일 오류를 수정해줘');
  // The stored lines stay intact; display items name what the person did not type.
  assert.deepEqual(detail.items.map(item => ({ text: item.text, origin: item.origin, detail: item.detail })), [
    { text: '/resume', origin: 'command', detail: undefined },
    { text: 'Command output', origin: 'command-output', detail: undefined },
    { text: '이전 대화를 요약해 이어서 진행했습니다.', origin: 'system', detail: 'Compacted context' },
    { text: '컴파일 오류를 수정해줘', origin: undefined, detail: undefined },
  ]);
  assert.ok(jsonl(rows).includes(JSON.stringify(command).slice(1, -1)));
  assert.equal(parseClaudeHistory('h', 'id', jsonl([{ type: 'user', message: { content: '<command-name>/review</command-name><command-args>src/main.ts</command-args>' } }]), 1).thread.title, '/review src/main.ts');
});

test('catalog and detail retain the same AI-generated title from a long transcript tail', async () => {
  const rows = [
    { type: 'user', sessionId: 'id', cwd: '/project', message: { content: '<command-name>/help</command-name>' } },
    { type: 'assistant', sessionId: 'id', message: { content: 'filler'.repeat(24000) } },
    { type: 'user', sessionId: 'id', message: { content: '실제 작업 질문' } },
    { type: 'ai-title', sessionId: 'id', aiTitle: '긴 기록의 자동 제목' },
  ];
  const contents = Buffer.from(jsonl(rows));
  const reader: ClaudeHistoryReader = {
    root: '/claude/projects', join: (...parts) => parts.join('/'),
    async entries(dir) { return dir === this.root ? [{ name: 'project', directory: true, size: 0, modified: 1 }] : [{ name: 'id.jsonl', directory: false, size: contents.length, modified: 1 }]; },
    async read(_file, start, length) { return contents.subarray(start, start + length).toString(); },
    close() {},
  };
  const history = new ClaudeHistory(async () => reader);
  try {
    const listed = (await history.list(host)).data[0];
    assert.equal(listed.title, '긴 기록의 자동 제목');
    assert.equal(listed.preview, '실제 작업 질문');
    assert.equal((await history.read(host, undefined, 'id')).thread.title, listed.title);
    assert.equal((await history.list(host, undefined, { search: '자동 제목' })).data.length, 1);
  } finally { history.shutdown(); }
});

test('Claude timeline groups a native completed turn and keeps tools, image bytes and thinking out of Q/A', () => {
  const rows = [
    { type: 'user', uuid: 'q', sessionId: 'id', message: { content: [{ type: 'image', source: { data: 'private-image-bytes' } }] } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'q', message: { stop_reason: 'tool_use', content: [
      { type: 'thinking', thinking: 'private-thinking' },
      { type: 'text', text: 'Checking the files' },
      { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'npm test', ignored: 'private-payload' } },
    ] } },
    { type: 'user', uuid: 'result', parentUuid: 'a1', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'Tests passed' }, { type: 'image', data: 'private-result-image' }] }] } },
    { type: 'assistant', uuid: 'a2', parentUuid: 'result', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fixed the parser' }] } },
    { type: 'assistant', uuid: 'other', session_id: 'another-session', message: { stop_reason: 'end_turn', content: 'wrong session' } },
    { type: 'assistant', uuid: 'nested', parent_tool_use_id: 'nested-tool', message: { stop_reason: 'end_turn', content: 'nested answer' } },
  ];
  const normal = parseClaudeHistory('h', 'id', jsonl(rows), 1);
  assert.equal(normal.timeline, undefined);
  const detail = parseClaudeHistory('h', 'id', jsonl(rows), 1, { includeActivity: true });
  assert.deepEqual(detail.items.map(item => item.text), ['', 'Checking the files', 'Fixed the parser']);
  assert.equal(detail.items[0].imageCount, 1);
  assert.ok(detail.items.every(item => item.turnId === 'claude-user:q' && item.turnStatus === 'completed'));
  assert.deepEqual(detail.timeline!.map(item => item.kind), ['user', 'assistant', 'command', 'tool', 'assistant']);
  assert.equal(detail.items[1].phase, 'commentary');
  assert.equal(detail.items[2].phase, 'final_answer');
  assert.ok(!/private-|wrong session|nested answer/.test(JSON.stringify(detail)));
});

test('Claude null stop reasons, idle durations, interrupted and failed messages do not certify completion', () => {
  const detail = parseClaudeHistory('h', 'id', jsonl([
    { type: 'user', uuid: 'q', message: { content: 'First task' } },
    { type: 'assistant', uuid: 'a', message: { content: 'An answer-shaped block', stop_reason: null } },
    { type: 'system', subtype: 'turn_duration', durationMs: 1234 },
    { type: 'user', uuid: 'q2', message: { content: 'Second task' } },
    { type: 'assistant', uuid: 'b', aborted: true, message: { content: 'Partial', stop_reason: 'end_turn' } },
    { type: 'user', uuid: 'q3', message: { content: 'Third task' } },
    { type: 'assistant', uuid: 'c', isApiErrorMessage: true, message: { content: 'Error', stop_reason: 'end_turn' } },
  ]), 1, { includeActivity: true });
  assert.deepEqual(detail.items.filter(item => item.kind === 'assistant').map(item => item.turnStatus), ['unknown', 'interrupted', 'failed']);
  assert.ok(detail.items.every(item => item.phase !== 'final_answer'));
});

test('matching SDK end-turn results prove streamed final text but cannot complete another session', () => {
  const rows = [
    { type: 'user', uuid: 'q', message: { content: 'Task' } },
    { type: 'assistant', uuid: 'a', user_message_uuid: 'q', message: { content: 'Completed text', stop_reason: null } },
    { type: 'result', session_id: 'another', subtype: 'success', is_error: false, stop_reason: 'end_turn', user_message_uuid: 'q' },
  ];
  assert.equal(parseClaudeHistory('h', 'id', jsonl(rows), 1).items[1].turnStatus, 'unknown');
  rows.push({ type: 'result', session_id: 'id', subtype: 'success', is_error: false, stop_reason: 'end_turn', user_message_uuid: 'q' });
  const completed = parseClaudeHistory('h', 'id', jsonl(rows), 1);
  assert.equal(completed.items[1].turnStatus, 'completed');
  assert.equal(completed.items[1].phase, 'final_answer');
  rows.push({ type: 'assistant', uuid: 'continues', message: { content: 'More work', stop_reason: null } } as any);
  assert.ok(parseClaudeHistory('h', 'id', jsonl(rows), 1).items.every(item => item.turnStatus === 'unknown'));
});

test('Claude partial pages do not invent an earlier prompt or merge across a later real prompt', () => {
  const detail = parseClaudeHistory('h', 'id', jsonl([
    { type: 'assistant', uuid: 'prefix', message: { content: 'Earlier prompt is outside this page' } },
    { type: 'assistant', uuid: 'prefix-final', message: { content: 'Its answer', stop_reason: 'end_turn' } },
    { type: 'user', uuid: 'new', message: { content: 'New task' } },
    { type: 'assistant', uuid: 'new-answer', message: { content: 'Working', stop_reason: null } },
  ]), 1, { includeActivity: true });
  assert.equal(detail.items[0].turnId, undefined);
  assert.equal(detail.items[1].turnId, undefined);
  assert.equal(detail.items[0].turnStatus, 'unknown');
  assert.equal(detail.items[1].turnStatus, 'completed');
  assert.equal(detail.items[3].turnId, 'claude-user:new');
  assert.equal(detail.items[3].turnStatus, 'unknown');
});

test('a conversation that has just begun is read from the file its CLI named, without another scan', async () => {
  const folder = '/claude/projects/project', file = `${folder}/fresh.jsonl`;
  const files: Record<string, Buffer> = { [`${folder}/old.jsonl`]: Buffer.from(jsonl([{ type: 'user', uuid: 'o', message: { content: 'Old question' } }])) };
  let scans = 0;
  const reader: ClaudeHistoryReader = {
    root: '/claude/projects', join: (...parts) => parts.join('/'),
    async entries(directory) {
      if (directory === this.root) { scans++; return [{ name: 'project', directory: true, size: 0, modified: 0 }]; }
      return Object.entries(files).map(([name, text]) => ({ name: name.split('/').at(-1)!, directory: false, size: text.length, modified: 1 }));
    },
    async stat(name) {
      if (!files[name]) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return { directory: false, size: files[name].length, modified: 1 };
    },
    async read(name, start, length) { return files[name].subarray(start, start + length).toString('utf8'); },
    close() {},
  };
  const history = new ClaudeHistory(async () => reader);
  try {
    // The catalog is remembered for a while, and is older than the new session.
    await history.list(host);
    assert.equal(scans, 1);
    history.noteTranscript(host.id, 'fresh', file);
    // Claude makes the file with the first message. Until then there is nothing
    // to read, which is not an error: a view that polls would blink it.
    const empty = await history.read(host, undefined, 'fresh', undefined, { includeActivity: true });
    assert.deepEqual([empty.thread.id, empty.items, empty.timeline, empty.nextCursor], ['fresh', [], [], null]);
    assert.equal(await history.usage(host, undefined, 'fresh'), null);

    const rows: object[] = [{ type: 'user', uuid: 'q', sessionId: 'fresh', cwd: '/project', message: { content: 'First question' } }];
    files[file] = Buffer.from(jsonl(rows));
    const asked = await history.read(host, undefined, 'fresh');
    assert.deepEqual(asked.items.map(item => item.text), ['First question']);
    assert.equal(asked.thread.cwd, '/project');
    rows.push({ type: 'assistant', uuid: 'a', sessionId: 'fresh', message: { content: 'First answer', usage: { input_tokens: 1200 } } });
    files[file] = Buffer.from(jsonl(rows) + '\n');
    assert.deepEqual((await history.read(host, undefined, 'fresh')).items.map(item => item.text), ['First question', 'First answer']);
    assert.equal((await history.usage(host, undefined, 'fresh'))?.usedTokens, 1200, 'the named file is still known');
    assert.equal(scans, 1, 'no other project is read for it');

    // A saved conversation whose file has gone is something else.
    history.noteTranscript(host.id, 'old', `${folder}/old.jsonl`);
    delete files[`${folder}/old.jsonl`];
    await assert.rejects(history.read(host, undefined, 'old'), /찾을 수 없습니다/);
    // And only a session's own file below the history folder counts.
    history.noteTranscript(host.id, 'outside', '/elsewhere/outside.jsonl');
    await assert.rejects(history.read(host, undefined, 'outside'), /찾을 수 없습니다/);
  } finally { history.shutdown(); }
});

test('a conversation resumed from another folder is found where its file is', async () => {
  const files: Record<string, Buffer> = { '/claude/projects/first/moved.jsonl': Buffer.from(jsonl([{ type: 'user', uuid: 'q', message: { content: 'Saved question' } }])) };
  let scans = 0;
  const reader: ClaudeHistoryReader = {
    root: '/claude/projects', join: (...parts) => parts.join('/'),
    async entries(directory) {
      if (directory === this.root) { scans++; return ['first', 'second'].map(name => ({ name, directory: true, size: 0, modified: 0 })); }
      return Object.entries(files).filter(([name]) => name.startsWith(`${directory}/`)).map(([name, text]) => ({ name: name.split('/').at(-1)!, directory: false, size: text.length, modified: 1 }));
    },
    async stat(name) {
      if (!files[name]) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return { directory: false, size: files[name].length, modified: 1 };
    },
    async read(name, start, length) { return files[name].subarray(start, start + length).toString('utf8'); },
    close() {},
  };
  const history = new ClaudeHistory(async () => reader);
  try {
    // The CLI names the file after the folder it runs in now.
    history.noteTranscript(host.id, 'moved', '/claude/projects/second/moved.jsonl');
    for (let poll = 0; poll < 3; poll++)
      assert.deepEqual((await history.read(host, undefined, 'moved')).items.map(item => item.text), ['Saved question']);
    // One that has not begun is nowhere, and that is no error.
    history.noteTranscript(host.id, 'fresh', '/claude/projects/second/fresh.jsonl');
    assert.deepEqual((await history.read(host, undefined, 'fresh')).items, []);
    assert.equal(scans, 1);
  } finally { history.shutdown(); }
});

test('the marks Claude puts around a pasted text show up neither in the question nor in the title', () => {
  const detail = parseClaudeHistory('fixture', 'native-session', jsonl([
    { type: 'user', uuid: 'q', message: { content: '\n\n<pasted_content id="4a84">\n붙여넣은 첫 줄\n둘째 줄\n</pasted_content id="4a84">\n' } },
  ]), 42);
  assert.deepEqual(detail.items.map(item => item.text), ['붙여넣은 첫 줄\n둘째 줄']);
  assert.ok(!JSON.stringify(detail.thread).includes('pasted_content'), JSON.stringify(detail.thread));
  assert.match(detail.thread.title, /^붙여넣은 첫 줄/);
});
