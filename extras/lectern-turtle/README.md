# Lectern-finding turtle (`lectern-turtle`)

Not part of the plant. A turtle that searches for a lectern, e.g. the library in a dungeon.

```
install lectern-turtle
lectern <facing> [radius] [rings] [nodig]
```

- `facing`: the direction the turtle faces at the start: `north` / `east` / `south` / `west` (F3 screen)
- `radius`: Geo Scanner radius (default 16, lowered automatically if too big)
- `rings`: how many spiral rings to search (default 8)
- `nodig`: don't break blocks; only move through air

With an Advanced Peripherals **Geo Scanner** equipped, it scans around itself and flies a square
spiral until it sees a lectern. Bookshelves count as "library nearby" and it heads there. Without a
scanner, it tunnels the spiral and checks the blocks next to itself.

When it finds a lectern it stops on top of it, prints the coordinates, saves them to `lectern.txt`
and waits: **R** returns to the start, **Q** quits there. Put coal or charcoal in its inventory and
it refuels by itself.
