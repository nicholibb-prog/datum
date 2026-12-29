"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function UnlockForm() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("Enter the desk token.");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setMessage("Checking the token.");
    let response: Response;
    try {
      response = await fetch("/api/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
    } catch {
      // A dropped connection used to leave the form on "Checking the token."
      // forever with no way forward but a reload.
      setMessage("Could not reach the desk. Check the connection and try again.");
      return;
    }
    if (response.status === 429) {
      setMessage("Too many attempts. Wait a minute.");
      return;
    }
    if (!response.ok) {
      setMessage("The token did not match.");
      return;
    }
    router.push("/");
    router.refresh();
  }

  return (
    <main className="datum" style={{ padding: "4rem 1.25rem" }}>
      <h1 className="word">Datum</h1>
      <p className="sub">{message}</p>
      <form onSubmit={onSubmit} className="toolbar" style={{ paddingInline: 0 }}>
        <Input
          type="password"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          aria-label="Desk token"
          className="min-h-11 max-w-sm"
          autoComplete="current-password"
        />
        <Button type="submit" className="min-h-11">
          Open the desk
        </Button>
      </form>
    </main>
  );
}
