import { createEffect, createSignal, For, onSettled, Show } from "solid-js";
import uPlot from "uplot";
import { usd, usdAxis } from "../lib/format.ts";
import { theme, token } from "../lib/theme.ts";
import { m } from "../paraglide/messages.js";

const niceSteps = Array.from({ length: 12 }, (_, i) => 10 ** (i - 4)).flatMap(
  (p) => [p, 2 * p, 5 * p],
);

type Column = {
  /** The x axis tick, such as "Dec 9". */
  label: string;
  value: number;
  /** Lines under the value in the tooltip. */
  details?: string[];
  /** A period still running, such as today: drawn fainter. */
  partial?: boolean;
};

/**
 * The top of the value axis. One spike would flatten every other column, so
 * past 1.6 times the 90th percentile the axis stops at 1.3 times it and the
 * taller columns are drawn clipped with their value on top.
 */
function axisTop(values: number[]): number {
  const max = Math.max(0, ...values);
  if (max <= 0) return 1;
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  const p90 =
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] ?? max;
  return sorted.length >= 8 && max > p90 * 1.6 ? p90 * 1.3 : max * 1.12;
}

/**
 * One series of columns over ordered categories (days), drawn by uPlot in the
 * theme's colours, with a hover tooltip per column. Takes the height of its
 * positioned parent.
 */
function ColumnChart(props: {
  columns: Column[];
  format: (value: number) => string;
  /** Ticks for the value axis. */
  formatAxis?: (value: number) => string;
  label: string;
}) {
  let host: HTMLDivElement | undefined;
  const [hover, setHover] = createSignal<
    | {
        index: number;
        left: number;
        top: number;
        band: { left: number; top: number; width: number; height: number };
      }
    | undefined
  >();

  let chart: uPlot | undefined;
  const [mounted, setMounted] = createSignal<HTMLDivElement>();
  const height = (el: HTMLDivElement) => Math.max(120, el.clientHeight);

  const build = (el: HTMLDivElement, columns: Column[]) => {
    chart?.destroy();
    setHover(undefined);
    const ink = token("--color-ink-3");
    const grid = token("--color-grid");
    const axis = token("--color-axis");
    const fill = token("--color-series-1");
    const xs = columns.map((_, i) => i);
    const ys = columns.map((c) => c.value);
    const full = columns.map((c) => (c.partial ? null : c.value));
    const partial = columns.map((c) => (c.partial ? c.value : null));
    const top = axisTop(ys);
    const bars = () =>
      uPlot.paths.bars?.({ size: [0.72, 28], gap: 2, radius: 0.22 });
    /** Labels every so many columns, as many as the current width has room for. */
    const every = (width: number) =>
      Math.max(
        1,
        Math.ceil(columns.length / Math.max(2, Math.floor(width / 72))),
      );
    const font = `11px ${token("--font-sans") || "system-ui"}`;
    chart = new uPlot(
      {
        width: el.clientWidth,
        height: height(el),
        // Room on the right for the last day's label, centred on its column.
        padding: [20, 16, 0, 0],
        legend: { show: false },
        select: { show: false, left: 0, top: 0, width: 0, height: 0 },
        cursor: {
          x: false,
          y: false,
          points: { show: false },
          drag: { x: false, y: false },
        },
        scales: {
          x: { time: false, range: [-0.6, columns.length - 0.4] },
          y: {
            range: () => [0, top],
          },
        },
        axes: [
          {
            stroke: ink,
            font,
            grid: { show: false },
            ticks: { show: true, stroke: axis, size: 4, width: 1 },
            border: { show: true, stroke: axis, width: 1 },
            splits: (u) =>
              xs.filter((i) => (columns.length - 1 - i) % every(u.width) === 0),
            values: (_u, splits) => splits.map((i) => columns[i]?.label ?? ""),
            gap: 6,
            size: 28,
          },
          {
            stroke: ink,
            font,
            grid: { stroke: grid, width: 1 },
            ticks: { show: false },
            // Steps of 1, 2 or 5 times a power of ten on every chart.
            incrs: niceSteps,
            values: (_u, splits) =>
              splits.map((v) => (props.formatAxis ?? props.format)(v)),
            size: 56,
            gap: 8,
          },
        ],
        series: [
          {},
          {
            label: props.label,
            fill,
            stroke: fill,
            width: 0,
            paths: bars(),
            points: { show: false },
          },
          {
            label: props.label,
            fill: `color-mix(in srgb, ${fill} 40%, transparent)`,
            stroke: fill,
            width: 1,
            dash: [3, 2],
            paths: bars(),
            points: { show: false },
          },
        ],
        hooks: {
          draw: [
            (u) => {
              // Clipped columns: a break near the top and the real value.
              const ctx = u.ctx;
              const ratio = devicePixelRatio;
              ctx.save();
              ctx.font = `600 ${11 * ratio}px ${token("--font-sans") || "system-ui"}`;
              ctx.textAlign = "center";
              ys.forEach((value, i) => {
                if (value <= top) return;
                const x = u.valToPos(i, "x", true);
                const y = u.valToPos(top, "y", true);
                // A break: two slashes cut through the column below its top.
                const width =
                  Math.min(
                    28,
                    Math.abs(u.valToPos(1, "x") - u.valToPos(0, "x")) * 0.72,
                  ) * ratio;
                ctx.strokeStyle = token("--color-surface");
                ctx.lineWidth = 2.5 * ratio;
                for (const offset of [10, 16]) {
                  ctx.beginPath();
                  ctx.moveTo(
                    x - width / 2 - 2 * ratio,
                    y + (offset + 3) * ratio,
                  );
                  ctx.lineTo(
                    x + width / 2 + 2 * ratio,
                    y + (offset - 3) * ratio,
                  );
                  ctx.stroke();
                }
                ctx.fillStyle = token("--color-ink");
                // Keep the label inside the plot at either edge.
                const text = props.format(value);
                const half = ctx.measureText(text).width / 2;
                const right = u.bbox.left + u.bbox.width;
                const at = Math.min(
                  Math.max(x, u.bbox.left + half),
                  right - half,
                );
                ctx.fillText(text, at, y - 6 * ratio);
              });
              ctx.restore();
            },
          ],
          setCursor: [
            (u) => {
              const index = u.cursor.idx;
              if (
                index === null ||
                index === undefined ||
                u.cursor.left === undefined ||
                u.cursor.left < 0
              ) {
                setHover(undefined);
                return;
              }
              const value = ys[index] ?? 0;
              const step = Math.abs(u.valToPos(1, "x") - u.valToPos(0, "x"));
              setHover({
                band: {
                  left: u.valToPos(index, "x") + u.over.offsetLeft - step / 2,
                  top: u.over.offsetTop,
                  width: step,
                  height: u.over.clientHeight,
                },
                index,
                left: u.valToPos(index, "x") + u.over.offsetLeft,
                top: u.valToPos(Math.min(value, top), "y") + u.over.offsetTop,
              });
            },
          ],
        },
      },
      [xs, full, partial],
      el,
    );
  };

  createEffect(
    () => [mounted(), props.columns, theme()] as const,
    ([el, columns]) => {
      if (el) build(el, columns);
    },
  );
  onSettled(() => {
    const el = host;
    if (!el) return;
    setMounted(el);
    const resize = new ResizeObserver(() =>
      chart?.setSize({ width: el.clientWidth, height: height(el) }),
    );
    resize.observe(el);
    return () => {
      resize.disconnect();
      chart?.destroy();
    };
  });

  const cut = () => {
    const values = props.columns.map((c) => c.value);
    const top = axisTop(values);
    return values.some((v) => v > top);
  };
  const partial = () => props.columns.some((c) => c.partial);

  const hovered = () => {
    const h = hover();
    return h ? { ...h, column: props.columns[h.index] } : undefined;
  };

  return (
    <div class="absolute inset-0 flex flex-col">
      <div
        ref={(el) => (host = el)}
        role="img"
        aria-label={props.label}
        class="relative min-h-0 w-full flex-1 overflow-hidden"
      />
      <Show when={partial() || cut()}>
        <div class="flex flex-wrap gap-x-4 gap-y-1 pt-2 pl-2 text-[11px] sm:pl-14 text-ink-3">
          <Show when={partial()}>
            <span class="flex items-center gap-1.5">
              <span class="size-2.5 rounded-[3px] border border-dashed border-series-1 bg-series-1/40" />
              {m.chart_legend_partial()}
            </span>
          </Show>
          <Show when={cut()}>
            <span class="flex items-center gap-1.5">
              <span class="font-semibold text-ink-2">{"//"}</span>
              {m.chart_legend_cut()}
            </span>
          </Show>
        </div>
      </Show>
      <Show when={hovered()}>
        {(h) => (
          <>
            <div
              class="pointer-events-none absolute rounded-md bg-ink/[0.06]"
              style={{
                left: `${h().band.left}px`,
                top: `${h().band.top}px`,
                width: `${h().band.width}px`,
                height: `${h().band.height}px`,
              }}
            />
            <div
              class="pointer-events-none absolute z-10 w-36 -translate-x-1/2 -translate-y-full rounded-lg bg-surface px-3 py-2 text-xs shadow-lg ring-1 ring-line-strong"
              style={{
                // Half its width from either edge, so it stays in the card.
                left: `clamp(4.5rem, ${h().left}px, calc(100% - 4.5rem))`,
                top: `${Math.max(h().top - 8, 52)}px`,
              }}
            >
              <div class="text-ink-2">
                {h().column?.label}
                <Show when={h().column?.partial}>
                  <span class="ml-1.5 text-ink-3">{m.chart_partial()}</span>
                </Show>
              </div>
              <div class="mt-0.5 text-sm font-semibold tabular text-ink">
                {props.format(h().column?.value ?? 0)}
              </div>
              <For each={h().column?.details ?? []}>
                {(line) => <div class="text-ink-2">{line}</div>}
              </For>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}

/** Cost per day in a card, the same height wherever it appears. */
export function CostChart(props: { columns: Column[] }) {
  return (
    <div class="px-3 pb-4 sm:px-4">
      <div class="relative h-[220px] sm:h-[280px]">
        <ColumnChart
          columns={props.columns}
          format={usd}
          formatAxis={usdAxis}
          label={m.chart_cost_title()}
        />
      </div>
      {/* The columns' values, which the drawing cannot tell a screen reader. */}
      <ul class="sr-only" aria-label={m.chart_cost_title()}>
        <For each={props.columns} keyed={(column) => column.label}>
          {(column) => (
            <li>
              {[
                `${column().label}: ${usd(column().value)}`,
                ...(column().details ?? []),
                ...(column().partial ? [m.chart_partial()] : []),
              ].join(", ")}
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}
