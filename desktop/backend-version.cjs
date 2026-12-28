function backendVersionError(health, expectedVersion) {
  if (!health?.ok || health.name !== "codex-harbor") return null;
  if (health.version === expectedVersion) return null;
  const runningVersion =
    typeof health.version === "string" && /^\d+\.\d+\.\d+$/.test(health.version)
      ? health.version
      : "알 수 없음";
  return new Error(
    `실행 중인 Harbor는 ${runningVersion}, 설치된 버전은 ${expectedVersion}입니다.\n\n` +
      "작업을 저장한 뒤 실행 중인 Harbor를 Ctrl+Q로 종료하고 다시 실행하세요.",
  );
}

module.exports = { backendVersionError };
