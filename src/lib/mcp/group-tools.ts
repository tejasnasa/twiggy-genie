import { z } from "zod";
import { createGroup, getGroup, listGroupsForUser } from "@/lib/commerce/groups";
import type { ToolDef } from "./tools";

const optional = <T extends z.ZodType>(schema: T) => schema.optional();

/**
 * Host-side group order helpers exposed over MCP (external assistants can start
 * a group order and share the link). Members join and add items on the web
 * group page, where each member's own profile guardrails apply.
 */
export const groupToolDefs: ToolDef[] = [
  {
    name: "create_group_order",
    title: "Create a group order",
    description:
      "Start a shared group order as host and get a share link (/group/{share_code}) that friends can open to join and add their own items. " +
      "Optionally pick an open restaurant up front (the host can change it while the group cart is empty). The group expires after 2 hours by default. " +
      "Each member's items are validated against that member's own diet and allergens; ordering happens on the group page.",
    shape: {
      restaurant_id: optional(z.string().min(1).max(40).describe("Open restaurant id to start the group order with")),
      display_name: optional(z.string().min(1).max(40).describe("Your display name shown to the group; defaults to your account name")),
    },
    async handler(ctx, args) {
      const view = await createGroup(ctx.db, ctx.userId, {
        restaurantId: (args.restaurant_id as string | undefined) || null,
        displayName: args.display_name as string | undefined,
      });
      return {
        ...view,
        share_path: `/group/${view.share_code}`,
        note: "Share this link with friends. They must be logged in to join; each member adds items for themselves and guardrails use their own profile.",
      };
    },
  },
  {
    name: "get_group_order",
    title: "Get a group order",
    description:
      "View a group order by share code: status (OPEN, LOCKED, ORDERED, CANCELLED), restaurant, members with per-member subtotals and budget flags, items with member attribution, and the overall pricing breakdown. Read-only.",
    shape: {
      share_code: z.string().min(1).max(40).describe("Share code from the /group/{share_code} link"),
    },
    async handler(ctx, args) {
      return getGroup(ctx.db, String(args.share_code ?? ""), ctx.userId);
    },
  },
  {
    name: "list_groups",
    title: "List my group orders",
    description: "List the most recent group orders you host or belong to, newest first, with status, restaurant, member count, item count and totals.",
    shape: {
      limit: optional(z.number().int().min(1).max(10).describe("Max groups to return; default 5")),
    },
    async handler(ctx, args) {
      const limit = typeof args.limit === "number" ? args.limit : 5;
      const groups = await listGroupsForUser(ctx.db, ctx.userId, limit);
      return { groups };
    },
  },
];
