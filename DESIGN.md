# DESIGN.md: TOKO ACIL Admin Ledger

## Identity and Brand Origin

TOKO ACIL uses a heritage monogram emblem (`assets/static.png`): deep espresso (`#1B100A`), dark oxblood (`#4A1A0E`), and burnished antique brass (`#C79238`). The local admin dashboard adopts a warm merchant ledger aesthetic drawn directly from that emblem rather than generic tech-cyan or dark SaaS defaults.

## Dials

Dial: ENERGY 2 / RHYTHM 2 / MOTION 1

- **ENERGY 2 (Balanced):** confident display typography for the primary revenue figure and clear structural rules, paired with calm tabular surfaces for operational scanning.
- **RHYTHM 2 (Consistent with intentional breaks):** an asymmetric overview split (65% daily revenue chart, 35% stock alerts), followed by full-width structured ledgers.
- **MOTION 1 (Hover and focus transitions only):** crisp 150ms state feedback on controls and navigation with zero endless loops or decorative entrance choreography.

## Palette (WCAG AA Verified)

### Light Mode (Default: Warm Ivory Ledger)

- Canvas: `#F6F2EA` (warm archival paper)
- Surface: `#FFFFFF` (ledger sheet)
- Subtle surface: `#EFE9DD` (table headers and hover tint)
- Primary ink: `#1B100A` (16.72:1 on canvas, 18.66:1 on surface)
- Secondary ink: `#54463A` (8.13:1 on canvas, 9.07:1 on surface)
- Deliberate accent (deep antique brass): `#8C5C14` (5.74:1 on white, 5.14:1 on canvas; `#FFFFFF` text on accent = 5.74:1)
- Strong control border: `#7A6B58` (5.16:1 on white)

### Dark Mode (Toggle: Deep Espresso Vault)

- Canvas: `#160F0B` (matches logo background)
- Surface: `#211711` (warm walnut)
- Subtle surface: `#2C1F17` (lifted walnut)
- Primary ink: `#F5EFE6` (16.59:1 on canvas, 15.37:1 on surface)
- Secondary ink: `#C6B7A6` (9.69:1 on canvas, 8.97:1 on surface)
- Deliberate accent (burnished brass): `#D49E3F` (7.33:1 on surface; `#160F0B` text on accent = 7.91:1)
- Strong control border: `#8A715D` (3.85:1 on surface)

## Typography

- Display headings: `"Iowan Old Style", "Palatino Linotype", "Book Antiqua", Georgia, serif` to echo the serif TA monogram in `assets/static.png`.
- UI and tables: `"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif` with `font-variant-numeric: tabular-nums` so rupiah totals align vertically down every column.
- Code identifiers (order codes, Discord IDs, Group IDs): `"Cascadia Mono", Consolas, monospace` at body-small size only, never as decorative display headings.

## Identity Motif

A double-rule brass ledger header (`2px solid var(--accent)` above a `1px` warm hairline) paired with the real circular TOKO ACIL monogram (`assets/static.png`), repeated cleanly across the navigation header and primary view headers.
