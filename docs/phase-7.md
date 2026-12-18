# Phase 7 - Mạo Hiểm Bí Cảnh

Status: **complete**. Verified against the live client on 2026-12-18.

## Finding it

It is not on the red utility strip. It lives in the **activity strip** at the
top of the screen, which pages with `.act-pg.up` / `.act-pg.down` and shows the
current page in `.act-pgnum`.

**The page is not fixed.** The strip lists what a character has unlocked, so
the entry lands differently per account - measured:

| Account | Level | Page |
| --- | --- | --- |
| `namdongngac0` | 52 | 1 |
| `namdongngac` | 80 | 2 |
| `namdongngac3` | 80 | 2 |

So the task searches every time rather than going to a remembered spot. It
pages forward and stops when `.act-pgnum` returns to where it started, which
terminates on a strip that wraps without assuming how many pages there are. A
collapsed strip is expanded first, and a missing entry is reported as missing
rather than paged after forever.

Its label is clipped to `Mạo Hiểm ...` on a narrow screen, so matching uses the
full text of `.activity-label-text`, never what is drawn. The match is on the
whole phrase: `Huy Chương Mạo Hiểm` sits on the same strip and shares a prefix.

The board opens as `.sth-root`, outside the `.mc-win` list: a scan for game
windows does not see it.

## The board

| Control | Selector | Meaning |
| --- | --- | --- |
| Đổ Xí Ngầu | `.sth-big.pt` | roll once; its `.sth-count` is the dice left today |
| XN May Mắn | `.sth-big.xy` | separate allowance, untouched by this task |
| Tự Động | `.sth-big.auto` | opens the auto dialog |
| Thoát | `.sth-exit` | closes the board |

## The auto dialog has two faces

`.mc-win.sth-autowin` renders one of two states, and which one is the only
reliable way to tell whether a batch is running:

**Idle** — `Auto：` · `input.sth-n` · `Lần` · **Bắt đầu**
**Running** — `Tự động tầm bảo...` · `Còn N lần` · `.sth-time` countdown · **Dừng** · **Nhanh**

The count can only be set in the idle state, which is why a batch already
under way is stopped first.

## The board must stay open

Measured: with `.sth-root` closed for 150 seconds, `remaining` stayed at 1, the
dice stayed at 25, and the countdown **restarted** on reopen - no roll was
spent. With the board open over the same span:

```
+30s  dice=25 running=true  remaining=1 countdown=1:28
+60s  dice=25 running=true  remaining=1 countdown=0:58
+90s  dice=25 running=true  remaining=1 countdown=0:28
+120s dice=25 running=true  remaining=0 countdown=1:58
+150s dice=24 running=false log="Khi tầm bảo đã thuận lợi đánh bại kẻ địch!"
```

So the board is held open on purpose - but only for as long as it is earning.
It covers the screen, and no other task on that account can open its own panel
meanwhile, so it is given back the moment it stops paying for itself:

| Situation | Board |
| --- | --- |
| a batch is rolling | **kept** - closing it stalls the countdown |
| `probe` says ready (a start follows at once) | **kept** |
| dice gone for the day | closed |
| waiting out a refusal | closed |
| a start was refused, or nothing to do | closed |
| the operator stopped the task | closed, via `release()` |

`gate()` runs before `probe()`, so "ready" really does mean `run()` follows
immediately - keeping the board across that gap costs nothing.

`AutomationTask.release()` is the general hook: the orchestrator calls it when
a loop ends, for any reason, so a task can hand back whatever it holds. It is
best-effort - the session may already be closed - and a failure there is
logged, never raised. Twenty-five rolls take about 50 minutes, and for that
stretch this task does own the screen.

## `max` is the dice left, not the daily allowance

The input declares `min="1" max="25"` with 25 dice and `max="24"` with 24. It
cannot stand in for the day's budget, so `DAILY_ROLLS = 25` carries that and
`usedToday` is derived from the dice counter instead. Reading `max` for the
cap, as an earlier draft did, reported `0/24` after a roll had been spent.

## Two fault states, both seen live

**Running with nothing left.** The dialog says `Tự động tầm bảo...` with
`Còn 0 lần` and a countdown that keeps cycling, but no roll is ever spent -
found on two accounts at once. Left alone the task would wait out a clock that
means nothing, so `probe()` treats it as ready and `run()` stops and restarts
with a full batch:

```
namdongngac3: dice=19 running=true remaining=0 countdown=1:58
  PROBE: ready=true - đang chạy nhưng còn 0 lượt - cần khởi động lại
  RUN:   performed - đặt 19 lượt; lượt cũ kẹt ở 0 - đã dừng
```

A count that cannot be read is *not* treated as stuck - that would restart a
healthy batch.

**The board refusing.** A start can be ignored because the character is held
on the board; the reason is in `.sth-msg`:

> Trúng phải buff bất động trong 5 phút, có thể cầu cứu bạn bè giúp đỡ hoặc
> dùng vàng để giải trừ (còn ~1:08)

That is a condition to wait out, so it is reported `blocked` rather than
`failed`, with the wait taken from the game's own clock in the message. The
first draft reported a bare "đã bấm nhưng game không chuyển sang đang chạy",
which looked like a bug in the click and was not.

Restarting also waits for the dialog to finish swapping its body - stopping
replaces the running layout with the idle one, and pressing **Bắt đầu** into a
half-rendered dialog silently does nothing. Confirmation polls the dialog
rather than clicking again: a second click would risk a second batch.

## Observation, not judgement

The dialog keeps its own log (`.sth-log`). The task forwards new text through
`context.logger` once per change - the game's own wording, untouched. Nothing
here decides what counts as abnormal; the operator reads what the game said.

## What the task does

One action per pass, as the task rules require:

1. find the entry on the strip, wherever this account keeps it, and open the
   board and its auto dialog;
2. if a batch is running, press **Dừng** - the count is not settable otherwise;
3. set the count to `min(input max, dice left)`;
4. press **Bắt đầu**, hit-tested, and confirm from the dialog that it really
   started;
5. leave the board open.

Afterwards `probe()` reports progress every pass and returns `exhausted` once
the dice reach zero, so the loop stops and the panel tags it.

Live run:

```
PROBE: ready=true - còn 24 lượt xí ngầu (1/25)
RUN:   performed - đặt 24 lượt - mỗi lượt ~2 phút, dự kiến 48 phút
+1p:   đang chạy - còn 24 lượt, lượt sau 0:58
+2p:   đang chạy - còn 23 lượt, lượt sau 1:58
       game báo: Bạn nhận 206511 Ngân Phiếu
```

## Tests

`tests/fixtures/secret-realm-page.html` reproduces the paging strip, the board,
both dialog faces, the `max`-mirrors-dice behaviour and the roll cycle, with a
`tick()` hook so tests need no real two-minute wait. It can move the entry to
any page, remove it entirely, force the stuck state and raise a board notice,
so every branch above is covered offline. 24 tests in
`tests/integration/secret-realm.slow.test.ts`.

## Not done

**Nhanh** (the "fast" button in the running state) is left alone - it was not
asked for, and what it costs has not been established.
