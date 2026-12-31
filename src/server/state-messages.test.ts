import test from "node:test";
import assert from "node:assert/strict";
import type { MailboxMessage } from "../shared/mailbox.js";
import type { AppState } from "../shared/types.js";
import { StateMessages } from "./state-messages.js";

const state = (more: Partial<AppState> = {}) =>
  ({ hosts: [], terminals: [{ id: "a", title: "탭 \"하나\"" }], ...more }) as unknown as AppState;

test("a state has a new version only when something in it changed", () => {
  let now = state();
  const messages = new StateMessages(() => now);
  const first = messages.next();
  assert.deepEqual(JSON.parse(first.text), { type: "state", state: now });
  now = state();
  assert.equal(messages.next(), first);
  now = state({ terminals: [{ id: "a", title: "다른 이름" }] as AppState["terminals"] });
  const second = messages.next();
  assert.notEqual(second.version, first.version);
  assert.deepEqual(JSON.parse(second.text), { type: "state", state: now });
  now = state();
  const third = messages.next();
  assert.equal(third.text, first.text);
  assert.notEqual(third.version, first.version, "a window that saw the second one needs it");
});

test("the mailbox is written out once for each list, whatever else changes", () => {
  let written = 0;
  const letter = (id: string) => {
    const content = { id, text: "여러 줄\n\"말\"" };
    return { ...content, toJSON: () => (written++, content) } as unknown as MailboxMessage;
  };
  let mailbox = [letter("m2"), letter("m1")];
  let title = "가";
  const messages = new StateMessages(() => state({ mailbox, terminals: [{ id: "a", title }] as AppState["terminals"] }));
  const text = () => JSON.parse(messages.next().text).state as Required<AppState>;
  assert.deepEqual(text().mailbox.map((message) => message.id), ["m2", "m1"]);
  for (title of ["나", "다", "라"]) assert.equal(text().terminals[0].title, title);
  assert.deepEqual(text().mailbox[0], { id: "m2", text: "여러 줄\n\"말\"" });
  assert.equal(written, 2);
  const { version } = messages.next();
  mailbox = [letter("m3"), ...mailbox];
  assert.equal(messages.next().version, version + 1);
  assert.deepEqual(text().mailbox.map((message) => message.id), ["m3", "m2", "m1"]);
  assert.equal(written, 5);
});
