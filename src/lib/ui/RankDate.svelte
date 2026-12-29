<script lang="ts">
  import { tick } from 'svelte';
  import Calendar from '@lucide/svelte/icons/calendar-days';
  import Left from '@lucide/svelte/icons/chevron-left';
  import Right from '@lucide/svelte/icons/chevron-right';
  import Picker from './Picker.svelte';
  import Flyout from './Flyout.svelte';

  let {
    value,
    min,
    max,
    onchange,
  }: { value: string; min: string; max: string; onchange: (date: string) => void } = $props();
  const id = $props.id();
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  const clamp = (date: string) => (date < min ? min : date > max ? max : date);
  const yearOf = (date: string) => Number(date.slice(0, 4));
  const monthOf = (date: string) => Number(date.slice(5, 7));
  let trigger = $state<HTMLButtonElement>();
  let grid = $state<HTMLTableElement>();
  let open = $state(false);
  let cursor = $state('');
  const date = $derived(cursor || clamp(value));
  const year = $derived(yearOf(date));
  const month = $derived(monthOf(date));
  const years = $derived(
    Array.from({ length: yearOf(max) - yearOf(min) + 1 }, (_, i) => ({
      text: yearOf(max) - i + ' 年',
      value: String(yearOf(max) - i),
    })),
  );
  const months = $derived(
    Array.from({ length: 12 }, (_, i) => i + 1)
      .filter(
        (n) => (year !== yearOf(min) || n >= monthOf(min)) && (year !== yearOf(max) || n <= monthOf(max)),
      )
      .map((n) => ({ value: String(n), text: n + ' 月' })),
  );
  const rows = $derived.by(() => {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    return Array.from({ length: 6 }, (_, week) =>
      Array.from({ length: 7 }, (_, day) =>
        iso(new Date(Date.UTC(year, month - 1, week * 7 + day - first + 1))),
      ),
    );
  });
  function shift(delta: number) {
    const end = new Date(Date.UTC(year, month + delta, 0)).getUTCDate();
    const day = Math.min(end, Number(date.slice(-2)));
    return clamp(iso(new Date(Date.UTC(year, month - 1 + delta, day))));
  }
  async function move(event: KeyboardEvent) {
    const day = new Date(date);
    const delta: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -day.getUTCDay(),
      End: 6 - day.getUTCDay(),
    };
    if (Object.hasOwn(delta, event.key)) {
      day.setUTCDate(day.getUTCDate() + delta[event.key]);
      cursor = clamp(iso(day));
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      cursor = shift((event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 12 : 1));
    } else return;
    event.preventDefault();
    await tick();
    grid?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true });
  }
  function select(date: string) {
    if (date < min || date > max) return;
    open = false;
    trigger?.focus({ preventScroll: true });
    if (date !== value) onchange(date);
  }
</script>

<button
  class="date"
  bind:this={trigger}
  aria-label={'选择榜单日期 ' + value.replaceAll('-', ' / ')}
  aria-haspopup="dialog"
  aria-expanded={open}
  aria-controls={open ? id : undefined}
  onclick={() => {
    cursor = clamp(value);
    open = !open;
  }}
>
  <Calendar size={17} /><span>{value.replaceAll('-', ' / ')}</span>
</button>
{#if open && trigger}
  <Flyout {id} anchor={trigger} align="center" width={348} label="榜单日历" close={() => (open = false)}>
    <div class="calendar">
      <div class="months">
        <button
          class="arrow"
          aria-label="上个月"
          disabled={date.slice(0, 7) === min.slice(0, 7)}
          onclick={() => (cursor = shift(-1))}
        >
          <Left size={18} />
        </button>
        <Picker
          label="年份"
          width="112px"
          items={years}
          value={String(year)}
          onchange={(n) => (cursor = shift((Number(n) - year) * 12))}
        />
        <Picker
          label="月份"
          width="86px"
          items={months}
          value={String(month)}
          onchange={(n) => (cursor = shift(Number(n) - month))}
        />
        <button
          class="arrow"
          aria-label="下个月"
          disabled={date.slice(0, 7) === max.slice(0, 7)}
          onclick={() => (cursor = shift(1))}
        >
          <Right size={18} />
        </button>
      </div>
      <table bind:this={grid} role="grid" aria-label={year + ' 年 ' + month + ' 月'}>
        <thead>
          <tr>
            {#each weekdays as heading (heading)}<th scope="col">{heading}</th>{/each}
          </tr>
        </thead>
        <tbody>
          {#each rows as week, i (i)}
            <tr>
              {#each week as day (day)}
                <td aria-selected={day === value}>
                  <button
                    class={['day', { other: monthOf(day) !== month, selected: day === value }]}
                    aria-label={yearOf(day) + ' 年 ' + monthOf(day) + ' 月 ' + Number(day.slice(-2)) + ' 日'}
                    data-date={day}
                    data-initial={day === date ? '' : undefined}
                    tabindex={day === date ? 0 : -1}
                    disabled={day < min || day > max}
                    onkeydown={move}
                    onclick={() => select(day)}
                  >
                    {Number(day.slice(-2))}
                  </button>
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
      <div class="foot">
        <span class="muted">可选至 {max.replaceAll('-', ' / ')}</span>
        <button class="link" onclick={() => select(max)}>最新榜单</button>
      </div>
    </div>
  </Flyout>
{/if}

<style>
  .date {
    display: flex;
    align-items: center;
    gap: 9px;
    font-variant-numeric: tabular-nums;
    font-weight: 550;
    font-size: 14px;
    height: 42px;
    padding: 0 8px;
    border-radius: var(--button-radius);
    corner-shape: var(--button-shape);
    white-space: nowrap;
  }
  .date:hover,
  .date[aria-expanded='true'] {
    color: var(--accent);
  }
  .calendar {
    padding: 14px;
  }
  .months :global(.a-select-dropdown__item) {
    padding-inline: 7px;
  }
  .months :global(.a-select-dropdown__item-text) {
    white-space: nowrap;
  }
  .months,
  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
  }
  .foot {
    border-top: 1px solid var(--line);
    padding: 9px 4px 0;
    font-size: 13px;
  }
  .arrow,
  .day {
    display: grid;
    place-items: center;
    border-radius: var(--button-radius-sm);
    corner-shape: var(--button-shape);
    width: 100%;
    min-height: 39px;
    font-variant-numeric: tabular-nums;
  }
  .arrow {
    max-width: 40px;
  }
  .day:focus-visible {
    outline-offset: -3px;
  }
  .arrow:enabled:hover,
  .day:enabled:hover {
    background: var(--soft);
    color: var(--accent);
  }
  .other {
    color: var(--muted);
  }
  .day:disabled {
    opacity: 0.34;
  }
  .day.selected,
  .day.selected:enabled:hover {
    background: #c3375c;
    color: white;
    box-shadow: var(--primary-shadow);
  }
  .day.selected:focus-visible {
    outline-color: white;
  }
  table {
    border-collapse: collapse;
    table-layout: fixed;
    width: 100%;
    margin: 8px 0;
  }
  td {
    padding: 1px;
  }
  th {
    height: 33px;
    color: var(--muted);
    font-size: 12px;
    font-weight: 500;
  }
  @media (max-width: 680px) {
    .date {
      font-size: 13px;
      padding-inline: 3px;
      gap: 6px;
    }
    .day {
      min-height: 42px;
    }
  }
  @media (max-width: 350px) {
    .calendar {
      padding: 9px;
    }
    .date {
      font-size: 12px;
      gap: 4px;
    }
  }
</style>
