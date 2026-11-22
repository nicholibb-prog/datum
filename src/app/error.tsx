"use client";

import { Button } from "@/components/ui/button";

export default function Error({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="datum" style={{ padding: "4rem 1.25rem" }}>
      <h1 className="word">The desk could not render</h1>
      <p className="sub">The page failed while drawing. The feeds are unchanged.</p>
      <Button type="button" className="min-h-11" onClick={() => reset()}>
        Try again
      </Button>
    </main>
  );
}
