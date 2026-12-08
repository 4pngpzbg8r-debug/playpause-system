import { createFileRoute } from "@tanstack/react-router";
import { App as PlayPauseApp } from "@/client/App";

// The PLAYPAUSE operating system is a fully client-side operational app:
// localStorage preferences, audio alerts, and session state run in the browser
// only, so the whole app route renders client-side with SSR disabled.
export const Route = createFileRoute("/")({
  ssr: false,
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
