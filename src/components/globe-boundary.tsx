"use client";

import { Component, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

/**
 * Item 120: a stale dynamic chunk (old HTML, new build id) used to replace the
 * whole desk with the page-level "could not render" screen, whose reset() cannot
 * fix a hash mismatch. This boundary keeps the rail and offers the one action
 * that can: a reload.
 */
export class GlobeBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="globe-lost" role="alert">
          <p className="globe-note">
            The sphere could not load (a stale build is the usual cause). The rail on the right still carries every item.
          </p>
          <Button type="button" variant="outline" onClick={() => window.location.reload()}>
            Reload the desk
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}
