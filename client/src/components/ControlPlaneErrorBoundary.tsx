import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  onReload?: () => void;
}

interface State {
  failed: boolean;
}

export class ControlPlaneErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const onReload = this.props.onReload ?? (() => window.location.reload());
    return (
      <main className="control-error" role="alert">
        <h1>The control interface needs to reload.</h1>
        <p>The generated website and queue are still separate from this screen.</p>
        <button type="button" onClick={onReload}>Reload</button>
      </main>
    );
  }
}
