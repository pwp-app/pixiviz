export const closedSuggestions = { open: false, items: [], active: -1, status: 'idle' };

export function createSuggestions(publish) {
  let state = closedSuggestions;
  let lastQuery;
  let request;
  let composing = false;

  function set(next) {
    state = next;
    publish(next);
  }
  function close() {
    request?.abort();
    request = undefined;
    lastQuery = undefined;
    if (state.open) set(closedSuggestions);
  }
  function show(items, status = items.length ? 'ready' : 'empty') {
    set({ open: true, items, active: -1, status });
  }
  function search(query, config, refresh = false) {
    if (composing || config.disabled || config.readonly || query.length < (config.minLength ?? 0)) {
      close();
      return;
    }
    if (!refresh && lastQuery === query) return;
    request?.abort();
    lastQuery = query;
    if (!config.fetchSuggestions) {
      const term = query.toLowerCase();
      show((config.options ?? []).filter((item) => item.toLowerCase().includes(term)));
      return;
    }
    const controller = new AbortController();
    request = controller;
    show([], 'loading');
    void (async () => {
      try {
        const items = await config.fetchSuggestions(query, controller.signal);
        if (!controller.signal.aborted) show(items);
      } catch {
        if (!controller.signal.aborted) show([], 'error');
      }
    })();
  }
  function keydown(event, config, select) {
    if (
      composing ||
      event.isComposing ||
      event.keyCode === 229 ||
      config.disabled ||
      config.readonly
    )
      return;
    if (event.key === 'Escape' && state.open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Enter' && state.active >= 0) {
      event.preventDefault();
      select(state.items[state.active]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      search(event.currentTarget.value, config);
      if (!state.open) return;
      event.preventDefault();
      const size = state.items.length;
      if (size) {
        const active =
          event.key === 'ArrowDown'
            ? (state.active + 1) % size
            : state.active <= 0
              ? size - 1
              : state.active - 1;
        set({ ...state, active });
      }
    }
  }
  return {
    close,
    search,
    keydown,
    composition(active) {
      composing = active;
      if (active) close();
    },
  };
}
