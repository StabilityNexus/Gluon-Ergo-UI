/**
 * @file NodeRetryButton.tsx
 * @description Button that retries the Ergo nodes, shown only while none of them is reachable.
 * @module lib/components/blockchain/reactor
 */
import { RefreshCw } from "lucide-react";
import { Button } from "@/lib/components/ui/button";
import { useGluon } from "@/lib/hooks/useGluon";
import { isNodeError } from "@/lib/functions/reactor/availability";
import { cn } from "@/lib/utils/utils";

export function NodeRetryButton({ className }: { className?: string }) {
  const { status, error, isRefreshing, refresh } = useGluon();
  if (status !== "error" || !isNodeError(error)) return null;

  return (
    <Button type="button" variant="outline" size="sm" className={className} disabled={isRefreshing} onClick={() => void refresh().catch(() => {})}>
      <RefreshCw className={cn("h-4 w-4", isRefreshing && "animate-spin")} aria-hidden="true" />
      Retry
    </Button>
  );
}
