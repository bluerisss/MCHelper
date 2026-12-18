# Phase 6 - Manor (`Trang viên`)

Status: **complete**. Verified against the live client on 2026-12-18.

## The cycle is paced by the soil, not by growth

The shop says every crop takes "60 phút" to grow, which reads like a wait
before harvesting. It is not:

```text
plant → ripe immediately → harvest → plot sits "frozen" for 60 minutes → plant again
```

A crop can be taken the moment it is planted; the hour is how long the *plot*
is unusable afterwards.

So one sweep does the whole cycle, in this order:

1. harvest anything already ripe - a ripe plot cannot be planted into;
2. plant the free plots, up to the operator's limit;
3. **harvest what was just planted**, which is what starts the replant timer.

Skipping step 3 would leave the crop standing in the ground and park its
harvest until the next sweep, delaying the timer by the same amount. The task
then waits 90 minutes - clear of the plot's 60, with margin for a sweep that
runs late. Where nothing can be planted (every plot still cooling, or stamina
spent) the pass is skipped and the next one picks it up.

**There is no daily cap.** The game limits this with the timer, not a counter,
so the task never reports itself finished for the day. Its `dailyLimit` of 48
is only the scheduler's runaway guard.

## Plot states

Everything needed is in the DOM: `data-slot`, `data-until` (epoch ms) and a
tooltip that spells the state out.

| State | Signal | Tooltip |
| --- | --- | --- |
| `empty` | `.es-ground.open`, no sprite | `Đất trống - nhấp để trồng` |
| `ripe` | `.es-farm.ripe` | `…đã trưởng thành\nNhấp để thu hoạch` |
| `cooling` | `.es-ground.frozen` + `data-until` | `…Thời gian trồng lần sau: 14:57` |
| `locked` | `.es-ground.locked` | `Chưa mở` / `Mở rộng: cần 120000 ngân phiếu` |

When every plot is cooling, the probe waits for the **soonest** `data-until`
rather than a flat 90 minutes.

## Crops

Ten, read from the shop rather than hardcoded - all 10.000 bạc, all 60
minutes, differing only in yield:

| Crop | Yield |
| --- | --- |
| Nham Quái / Tinh Thụ / Tinh Quái / Nhện Tơ / Cự Hùng **Thường** | 100 |
| the same five, **Hiếm** | 50 |

The rare ones yield half as much for the same price, so the difference is
presumably in *what* drops rather than how much. That is not something the UI
states, and it has not been verified.

The operator ticks crops with ⚙, same as dungeons. With several ticked they
are planted round-robin across the free plots.

## "At most N plots"

Planting all four plots costs 40.000 bạc a sweep, so the panel offers a limit.
It is declared by the task, not hardcoded in the UI:

```ts
public readonly optionsSchema = {
  choicesKey: "crops",
  limit: { key: "maxPlots", label: "Số ô tối đa mỗi lượt", max: 24 },
} as const;
```

`TaskView.optionsSchema` carries it to the panel, which renders the tick list
and - only when a task declares one - a numeric field. A future task gains the
same control by declaring it; the panel needs no change.

## Stamina: measured, not assumed

The manor shows `Lực h.động: 450/450`, and the brief expected planting to spend
it. **It does not.** The tooltip is explicit:

> Mỗi lần **trộm** tốn 10 điểm hành động. Mỗi ngày tự hồi đầy.

Measured across a plant and a harvest on own plots: 450/450 before, 450/450
after. The points pay for *stealing from other players*, which this task does
not do.

The check is implemented anyway - at zero stamina the task skips and waits for
the next sweep, as asked - but with this flow it will not trigger. Worth
knowing rather than discovering later from a task that never runs.

## Not every list is always readable

The crop shop opens *onto a free plot* - it is "what shall I plant here". With
all four plots busy it cannot open at all, so `listTaskChoices` returns an
empty list and the panel says so, rather than implying there are no crops.

## Tests

`tests/fixtures/manor-page.html` reproduces the manor offline: the late-
painting scene, all four plot states, the two mode buttons, the shop that only
opens onto a free plot, immediate ripening, and the replant timer. 29 tests in
`tests/integration/manor.slow.test.ts`.

Verified live: four empty plots → `performed - thu 4 ô, trồng 4 ô` → all four
`cooling`. Run again immediately, the probe reports `4 ô đang chờ trồng lại`
and the pass is skipped.
