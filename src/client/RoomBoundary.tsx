import { Component, type ReactNode } from "react";

/** What goes wrong in one room must not take the terminals with it. */
export class RoomBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="teams-broken" role="alert">
        <p>이 화면을 그리지 못했습니다. 하던 일과 터미널은 그대로입니다.</p>
        <small>{error.message}</small>
        <button type="button" onClick={() => this.setState({ error: undefined })}>
          다시 열기
        </button>
      </div>
    );
  }
}
