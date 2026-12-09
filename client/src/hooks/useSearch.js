import { useEffect, useState } from "react";
import { api } from "../lib/api";

const DEBOUNCE_MS = 200;

/**
 * Workspace-wide search for the sidebar. Queries are debounced, a superseded
 * request is cancelled, and the search re-runs when the shared tree changes so
 * another person's edit cannot leave a stale result behind. The tree is only a
 * change signal here; its contents are not searched on the client.
 */
export function useSearch({ query, tree }) {
  const term = String(query ?? "").trim();
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!term) {
      setResults([]);
      setError(null);
      setLoading(false);
      return undefined;
    }

    const controller = new AbortController();
    setLoading(true);

    const timer = window.setTimeout(() => {
      api(`/search?q=${encodeURIComponent(term)}`, { signal: controller.signal })
        .then((data) => {
          if (controller.signal.aborted) return;
          setResults(data.results ?? []);
          setError(null);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setError(err.message);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, DEBOUNCE_MS);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [term, tree]);

  return { results, loading, error };
}
