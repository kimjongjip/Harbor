import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import test from "node:test";
import { antigravityModels, readAcpAnswer } from "./side-antigravity.js";

// Shape of AgY 1.5.21's session/new reply, trimmed.
const level = (current: string) => ({
  id: "thought_level",
  category: "thought_level",
  type: "select",
  currentValue: current,
  options: ["low", "medium", "high", "xhigh"].map((value) => ({ value, name: value })),
});
const model = (current: string) => ({
  id: "model",
  category: "model",
  type: "select",
  currentValue: current,
  options: [
    { value: "gemini-4-neon", name: "Gemini 4 Neon" },
    { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
    { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
  ],
});
const available = {
  currentModelId: "gemini-4-neon-high",
  availableModels: [
    "gemini-4-neon-low",
    "gemini-4-neon-medium",
    "gemini-4-neon-high",
    "gemini-4-neon-xhigh",
    "gemini-4-carbon-low",
    "gemini-4-carbon-medium",
    "gemini-4-carbon-high",
    "gemini-pro-orchestrator",
  ].map((modelId) => ({ modelId, name: modelId })),
};

test("AgY's model list keeps each model's own thinking levels", () => {
  const catalog = antigravityModels([model("gemini-4-neon"), level("high")], available);
  assert.deepEqual(catalog.efforts, ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(catalog.models, [
    {
      id: "gemini-4-neon",
      name: "Gemini 4 Neon",
      isDefault: true,
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "high",
    },
    {
      id: "gemini-4-carbon",
      name: "Gemini 4 Carbon",
      isDefault: false,
      efforts: ["low", "medium", "high"],
    },
    {
      id: "gemini-pro-orchestrator",
      name: "Orchestrator (Carbon)",
      isDefault: false,
      efforts: [],
    },
  ]);
});

function agent(onSet: (configId: string, value: string) => unknown) {
  const fromAgent = new PassThrough(),
    toAgent = new PassThrough();
  const reader = createInterface({ input: toAgent });
  const send = (value: unknown) => fromAgent.write(JSON.stringify(value) + "\n");
  const sets: [string, string][] = [];
  let current = { model: "gemini-4-neon", level: "high" };
  reader.on("line", (line) => {
    const m = JSON.parse(line);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1 } });
    if (m.method === "session/new")
      send({
        id: m.id,
        result: {
          sessionId: "debate",
          models: available,
          configOptions: [model(current.model), level(current.level)],
        },
      });
    if (m.method === "session/set_config_option") {
      sets.push([m.params.configId, m.params.value]);
      const result = onSet(m.params.configId, m.params.value);
      if (result instanceof Error)
        send({ id: m.id, error: { code: -32602, message: result.message } });
      else {
        if (m.params.configId === "model") current.model = m.params.value;
        else current.level = m.params.value;
        const options: unknown[] = [model(current.model)];
        if (current.model !== "gemini-pro-orchestrator") options.push(level(current.level));
        send({ id: m.id, result: { configOptions: options } });
      }
    }
    if (m.method === "session/prompt") {
      send({
        method: "session/update",
        params: {
          sessionId: "debate",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "답변" } },
        },
      });
      send({ id: m.id, result: { stopReason: "end_turn" } });
    }
  });
  return {
    fromAgent,
    toAgent,
    sets,
    close() {
      reader.close();
      toAgent.end();
      fromAgent.end();
    },
  };
}

test("a requested AgY effort is applied per session, and a level the model lacks fails clearly", async () => {
  const ok = agent(() => undefined);
  try {
    assert.equal(
      await readAcpAnswer(ok.fromAgent, ok.toAgent, "/tmp/x", "gemini-4-carbon", "q", AbortSignal.timeout(3000), undefined, "low"),
      "답변",
    );
    assert.deepEqual(ok.sets, [["model", "gemini-4-carbon"], ["thought_level", "low"]]);
  } finally {
    ok.close();
  }
  const same = agent(() => undefined);
  try {
    await readAcpAnswer(same.fromAgent, same.toAgent, "/tmp/x", undefined, "q", AbortSignal.timeout(3000), undefined, "high");
    assert.deepEqual(same.sets, [], "the current level is left alone");
  } finally {
    same.close();
  }
  const refused = agent((id, value) =>
    id === "thought_level" && value === "xhigh"
      ? new Error('Thinking level "xhigh" is not offered for model "Gemini 4 Carbon"')
      : undefined,
  );
  try {
    await assert.rejects(
      readAcpAnswer(refused.fromAgent, refused.toAgent, "/tmp/x", "gemini-4-carbon", "q", AbortSignal.timeout(3000), undefined, "xhigh"),
      /Gemini effort를 적용하지 못했습니다: Thinking level "xhigh" is not offered/,
    );
  } finally {
    refused.close();
  }
  const none = agent(() => undefined);
  try {
    await assert.rejects(
      readAcpAnswer(none.fromAgent, none.toAgent, "/tmp/x", "gemini-pro-orchestrator", "q", AbortSignal.timeout(3000), undefined, "low"),
      /effort를 고를 수 없습니다/,
    );
  } finally {
    none.close();
  }
});
