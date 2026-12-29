<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import X from '@lucide/svelte/icons/x';
  import Back from '@lucide/svelte/icons/chevron-left';
  let {
    title,
    close,
    back,
    children,
    focus,
  }: {
    title: string;
    close: () => void;
    back?: () => void;
    children: Snippet;
    focus?: string;
  } = $props();
  const id = $props.id();
  let dialog: HTMLDialogElement;
  onMount(() => {
    dialog.showModal();
    // Announce a new step before its controls. In particular, don't send
    // touch users to the close button as each sheet opens.
    dialog.querySelector<HTMLElement>(focus ?? 'h2')?.focus({ preventScroll: true });
    return () => dialog.close();
  });
</script>

<dialog
  bind:this={dialog}
  aria-labelledby={id}
  closedby="any"
  oncancel={() => close()}
  onclick={(event) => {
    if (event.target === dialog) close();
  }}
>
  <section>
    <header>
      {#if back}<button class="icon" aria-label="返回" onclick={back}><Back size={21} /></button>{/if}
      <h2 {id} tabindex="-1">{title}</h2>
      <button class="icon" aria-label="关闭" onclick={close}><X size={20} /></button>
    </header>
    {@render children()}
  </section>
</dialog>

<style>
  dialog {
    max-width: min(480px, 100vw - 32px);
    width: 100%;
    max-height: min(86dvh, 840px);
    padding: 0;
    border: none;
    border-radius: var(--a-radius-xl);
    color: var(--text);
    background: var(--surface);
    box-shadow: var(--modal-shadow);
  }
  dialog:modal {
    overscroll-behavior: contain;
    animation: appear 0.18s var(--a-ease-soft) both;
  }
  dialog::backdrop {
    background: #12131d70;
    backdrop-filter: blur(5px);
    overscroll-behavior: contain;
    overflow: hidden;
  }
  section {
    padding: 18px 24px 26px;
  }
  header {
    display: flex;
    align-items: center;
    margin: 0 -8px 16px;
  }
  h2 {
    flex: 1;
    font-size: 20px;
    padding-left: 8px;
  }
  h2:focus {
    outline: none;
  }
  .icon + h2 {
    padding-left: 4px;
  }
  @media (max-width: 520px) {
    dialog {
      margin: auto 0 0;
      max-width: none;
      width: 100%;
      border-radius: 22px 22px 0 0;
      max-height: 92dvh;
    }
    section {
      padding: 14px 20px calc(22px + var(--safe));
    }
  }
</style>
