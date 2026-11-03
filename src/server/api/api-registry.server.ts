// Aggregated PLAYPAUSE API route registry. Each area module exports its own
// route table; the dispatcher matches against the concatenation in order.
import type { ApiRoute } from './router.server';
import { routes as commonRoutes } from './common.server';
import { routes as authRoutes } from './auth.server';
import { routes as teamRoutes } from './team.server';
import { routes as kidsRoutes } from './kids.server';
import { routes as cafeRoutes } from './cafe.server';
import { routes as menuRoutes } from './menu.server';
import { routes as pricingRoutes } from './pricing.server';
import { routes as membershipRoutes } from './memberships.server';
import { routes as shiftRoutes } from './shifts.server';
import { routes as inventoryRoutes } from './inventory.server';
import { routes as uploadRoutes } from './uploads.server';

export const routes: ApiRoute[] = [
  ...authRoutes,
  ...commonRoutes,
  ...kidsRoutes,
  ...pricingRoutes,
  ...membershipRoutes,
  ...cafeRoutes,
  ...menuRoutes,
  ...shiftRoutes,
  ...inventoryRoutes,
  ...uploadRoutes,
  ...teamRoutes,
];
