<script lang="ts">
  let { text, profile = false }: { text: string; profile?: boolean } = $props();
  const id = $props.id();
  let expanded = $state(false);
  let overflow = $state(false);

  function measure(node: HTMLParagraphElement) {
    const box = node.parentElement!;
    function update() {
      // Compare against the entire collapsed area, even after the last line
      // becomes a button. A wider window can make the text fit again.
      if (!expanded) overflow = node.scrollHeight > box.clientHeight + 1;
    }
    update();
    const resize = new ResizeObserver(update);
    resize.observe(node);
    return () => resize.disconnect();
  }
</script>

<div class={['description', { profile, clamp: !expanded, overflow }]}>
  <p {id} {@attach measure}>{text}</p>
  {#if overflow || expanded}
    <button class="link" aria-controls={id} aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
      {expanded ? '收起简介' : '展开简介'}
    </button>
  {/if}
</div>

<style>
  .description {
    --lines: 7;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    margin-top: 20px;
    font-size: 15px;
    --leading: 1.9;
    line-height: var(--leading);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .profile {
    --lines: 5;
    margin-top: 18px;
    max-width: 74ch;
    white-space: pre-line;
    --leading: 1.85;
    color: var(--muted);
  }
  /* Limit the text itself. A max-height on an auto-sized grid can leave
     an overflowing row covering the tags. The last line becomes a control
     after hydration only when the paragraph doesn't fit. */
  .clamp p {
    max-block-size: calc(var(--lines) * var(--leading) * 1em);
    overflow: hidden;
  }
  .clamp.overflow {
    grid-template-rows: auto calc(var(--leading) * 1em);
  }
  .clamp.overflow p {
    max-block-size: calc((var(--lines) - 1) * var(--leading) * 1em);
  }
  button {
    justify-self: start;
  }
  .clamp button {
    min-height: 0;
  }
</style>
