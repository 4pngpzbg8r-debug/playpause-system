import { createFileRoute } from "@tanstack/react-router";
import { App as PlayPauseApp } from "@/client/App";

// Browser-only preferences are read through a guarded initializer and session
// state is loaded in effects, so the initial loading screen can render on the server.
export const Route = createFileRoute("/")({
  component: Index,
  head: () => ({
    meta: [
      { title: "PLAYPAUSE OS — Business Operating System" },
      {
        name: "description",
        content:
          "PLAYPAUSE operating system sign-in: tickets, café POS, memberships, inventory, shifts and reports for the kids area and parents café.",
      },
      { property: "og:title", content: "PLAYPAUSE OS — Business Operating System" },
      {
        property: "og:description",
        content: "WHERE KIDS PLAY AND PARENTS PAUSE — one system for tickets, café POS, memberships, inventory and shifts.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

function Index() {
  return <PlayPauseApp />;
}
