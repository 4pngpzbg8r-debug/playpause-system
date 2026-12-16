# Kids Area and Dashboard reliability and layout

## What will change
- Trace the current errors that affect the Kids Area and Dashboard, then fix only reproducible issues in those flows.
- Stabilize the automatic Kids Area overtime check (the working assumption for “automatic server condition”), while keeping existing pricing, grace periods, and ticket rules unchanged.
- Refine the Kids Area and Dashboard layouts for clearer scanning and responsive use, preserving PLAYPAUSE’s existing theme and Arabic/English support.

## Verification
- Add or update focused tests for any changed business behavior and run the relevant test files.
- Check the preview for errors and review both pages at desktop and mobile widths.

## Technical details
- Keep server processing behind the existing authenticated API and preserve existing authorization.
- Use existing design tokens and components; limit styling changes to the two requested pages.
- If “automatic server condition” means the sync/connection indicator instead, adjust that work before changing its behavior.