import { Component, type ReactNode } from "react";

/** An optional editor failure must never take the running terminal UI down. */
export default class IdeBoundary extends Component<
  { children: ReactNode },
  { error: string }
> {
  state = { error: "" };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  render() {
    return this.state.error ? (
      <div className="harbor-ide-loading" role="alert" title={this.state.error}>
        편집기를 열지 못했습니다. 작업을 마친 뒤 Harbor를 다시 여세요.
      </div>
    ) : (
      this.props.children
    );
  }
}
