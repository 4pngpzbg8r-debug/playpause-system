import { createFileRoute } from "@tanstack/react-router";
import { App as PlayPauseApp } from "@/client/App";

// The PLAYPAUSE operating system is a fully client-side operational app:
// localStorage preferences, audio alerts, and session state run in the browser
// only, so the whole app route renders client-side with SSR disabled.
export const Route = createFileRoute("/")({
  ssr: false,
  component: Index,
});

function Index() {
  return <PlayPauseApp />;
}
