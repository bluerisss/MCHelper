# Phase 5 - Daily dungeons

Status: **working, with one game behaviour still unexplained.** Verified
against the live client on 2026-12-17 with a level 70 character.

## The flow, as the game actually works

The brief described it correctly; the exploration only pinned down selectors.

1. **Event board** - the minimap button whose title is
   `"Các sự kiện, phụ bản, BOSS kiến nghị (Phím tắt: Z)"` opens `.evl-win`.
   Switch to the `Phụ bản` tab and `.da-rows .da-row` lists every dungeon as
   four cells: *Tên | Cấp độ | Bản đồ | NPC nhận*.
2. **Travel** - the NPC cell holds a `.gi-link`. Clicking it **walks the
   character there**: `Điêu Linh Thôn` → `map-loading` → `Tiên Lạp Thành`, and
   the NPC dialog `.npc-win` opens by itself. This is the game's own shortcut,
   not pathfinding we invented.
3. **Collect tickets** - the dialog ("Người Dò Hang") lists `.npc-quest`
   buttons named `Mở Nhiệm Vụ <dungeon>`, each marked the usual MMO way:

   | Mark | Class | Title | Meaning |
   | --- | --- | --- | --- |
   | `!` | `s102` | `Có thể nhận` | can be taken |
   | `?` | `s104` | `Hoàn thành` | taken, waiting to be handed in |

   Clicking one opens a detail window (`.qp-win`) whose button reads **"Nhận"**
   or **"Xong"**. A ticket needs the full cycle, and both presses close the
   dialogs, so the NPC is reopened between steps. Three tickets per dungeon is
   the game's cap - once reached it stops offering that quest, which is how
   completion is detected.
4. **Auto-complete** - the `Tự động hoàn thành phụ bản` icon in the activity
   strip opens `.auto-task`: `.at-card` per dungeon, six to a page, two pages.
5. **Start** - pressing `Bắt đầu` raises a cost dialog
   (`Xác nhận mất 200.000 bạc?`); confirming starts an ~18 minute run.

## Choosing dungeons

Per account, ticked in the control panel. The list is **read from the live
game**, not hardcoded - a level 70 character sees seven rows, and the level
column decides which are offered:

```text
Mê Huyễn Động       Cấp 50 · Tiên Lạp Thành   ☑ khả dụng
Ảo Ma Tháp          Cấp 60 · Tiên Lạp Thành   ☑ khả dụng
Kho Báu Đại Mạc     Cấp 60 · Tiên Lạp Thành   ☑ khả dụng
Lục Tiên Cảnh       Cấp 80 · Tiên Lạp Thành   ☐ chưa đủ cấp
```

Settings live in `.gamepilot/task-options.json`, keyed by
`<accountId>::<taskId>`, and are forwarded to the task through
`TaskContext.options`. The scheduler stores them without understanding them,
so a future task can gain settings without the scheduler changing.

## What actually gates a run: the ticket

Dungeons **do** run concurrently - verified with two counting down at once
(`17:43` and `17:53`) and two books spent.

An earlier version of this document claimed the opposite. That was wrong, and
the mistake is worth keeping: two starts had been confirmed and only one ran,
so I concluded the game allowed one at a time. The real cause was that the
quest code was broken and no tickets had been collected - the second dungeon
had nothing to spend. Diagnosing from a failure while a *different* bug was
live produced a confident, wrong rule.

**Each run consumes one ticket**, collected from the NPC. Without one the
start is ignored outright: no timer, and nothing spent - not even the silver
the confirmation dialog asked about. So when a start is rejected and the NPC
has no quest left for it, the dungeon is retired for the day rather than
retried every five minutes.

A sweep is therefore: collect tickets, collect finished rewards, start every
selected dungeon that is idle and under its cap.

A card has three states, not two, and conflating the last two costs a run:

| Button | State text | Meaning |
| --- | --- | --- |
| `Bắt đầu` | `00:00` | idle |
| `Dừng` | `16:44` | running |
| `Nhận thưởng` | `Đã hoàn thành` | **finished - and still blocking the slot** |

A finished run still needs its reward collected, which the sweep does first.

## Counting

Unlike the pet arena, **the local count is authoritative**: the panel shows a
timer but no run counter, so there is nothing in the game to read. The cap is
3 runs per dungeon per day, tracked in `TaskState.counters` as
`dungeon:<name>` - a generic addition for any task whose limit is per item
rather than per run.

**A start is only counted once the panel confirms it.** Pressing the button
and paying the silver is not proof: the first live run pressed two buttons,
paid twice, and only one dungeon began counting down. Counting the click
would have burned a day's allowance on something that never happened.

## Resources

The operator chose "dùng thoải mái", so the task confirms the cost dialog
rather than stopping at it. Every confirmation is reported in the run log with
its amount:

```text
daily-dungeon: performed - đang chạy: Mê Huyễn Động;
  nhận quest: Kho Báu Đại Mạc;
  không có thẻ tự động: Ảo Ma Tháp;
  chi phí: Mê Huyễn Động: Xác nhận mất 200.000 bạc?
```

Each run also consumes one *Sách Tự Động Hoàn Thành Phụ Bản* while free runs
are exhausted (observed 16 → 15). The book count is read and reported.

## Five problems worth recording

All were found by running against the live game.

### 1. The title has commas

`"Các sự kiện, phụ bản, BOSS kiến nghị"` - an early search for
`"sự kiện phụ bản BOSS"` found nothing, because a `sed` used while inspecting
had stripped the commas from the output I was reading.

### 2. The panel renders after its window

Waiting for `.auto-task` to be visible returned a panel whose cards had no
layout yet, so every dungeon looked like it had no card and the sweep silently
did nothing. `openAutoDungeonPanel` now waits for a card button to have a real
box.

### 3. Playwright actionability times out on game controls

The pager arrows are 14×14 and the close buttons are often overlapped by
another window, so `clickSelector` timed out after 45 s. Navigation clicks -
opening, closing, paging - now go through the page. **The start button does
not**: it spends silver, so it still hit-tests that the button is the element
under its own centre before pressing.

### 4. The cost dialog is not a `.mc-win`

`.amount-dialog.confirm-dialog` lives outside the window list, so a scan for
game windows missed it entirely and `Bắt đầu` appeared to do nothing at all.
It also explains why the *second* dungeon's button was then refused by the hit
test - the dialog was covering it, and the refusal was correct.

### 5. Counting the click, not the outcome

See "Counting" above.

### 6. Clicking the quest took nothing

The first version clicked `.npc-quest` and considered the quest accepted. That
only opens the detail window; without pressing its button, **no ticket was ever
collected** - which is what the operator hit when they tried it. A ticket needs
`Nhận` then `Xong`, and the quest only disappears after three.

### 7. Only "!" treated as actionable

`readNpcQuests` marked a quest available only when it showed `!`. A quest
already taken shows `?`, so every hand-in was filtered out and **no ticket was
ever collected** - the failure the operator reported. Both marks are
actionable; `NpcQuestState` now distinguishes them.

### 8. "Finished" read as "running"

`Đã hoàn thành` is not a countdown, but it is not `00:00` either, so the first
state check called it running and the sweep waited forever on a dungeon that
had already finished. The state is now decided by the button label.

## Naming

The three places a dungeon is named do not agree, and neither list is complete:

| | Quest board | Auto panel |
| --- | --- | --- |
| `Ảo Ma Tháp` | listed | **absent** - cannot be auto-completed |
| `Thám Hiểm Di Tích` | **absent** | listed, and the NPC calls it `Thám Hiểm` |

`readDungeonCatalogue` merges both, and `sameDungeon` bridges the short and
long names by prefix rather than a hardcoded table. The picker marks what each
dungeon can actually do:

```text
☑ Mê Huyễn Động        Cấp 50 · Tiên Lạp Thành
☐ Ảo Ma Tháp           Cấp 60 · Tiên Lạp Thành · không auto được
☑ Thám Hiểm Di Tích    chỉ có ở bảng auto
```

## Tests

**401 passing**, all offline: 298 in the fast suite (~5s, `pnpm test`) and 103
in `*.slow.test.ts`, which drive whole game flows through a browser and run on
`pnpm test:all`. Phase 5 added 55, 48 of them in
`tests/integration/dungeon.slow.test.ts`.

`tests/fixtures/dungeon-page.html` reproduces the whole flow offline -
board, travel, the two-press quest cycle with its three-ticket cap, paginated
cards, the late render, the cost dialog, the finished-reward state, and the
ticket requirement - including switches to withhold a ticket or refuse a start
outright, which is what the counting rules are tested against.
