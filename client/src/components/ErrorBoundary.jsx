import { Component } from "react";
import { AlertCircle } from "./Icons.jsx";

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    console.error("Margin crashed:", error);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="crash">
          <span className="crash-icon" aria-hidden="true">
            <AlertCircle size={26} />
          </span>
          <h1>Something went wrong</h1>
          <p>The editor hit an unexpected error. Reloading usually fixes it.</p>
          <button type="button" className="btn primary" onClick={() => window.location.reload()}>
            Reload Margin
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
