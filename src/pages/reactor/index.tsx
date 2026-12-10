/**
 * @file index.tsx
 * @description Reactor dashboard page displaying AdjustPegPanel (while the reactor is unhealthy),
 * GluonStats, ProtonAPYBadge, historical charts, and GluonExplainer driven by GluonProvider.
 * @module pages/reactor
 */
"use client";

import PageLayout from "../layout";
import { AdjustPegPanel } from "@/lib/components/blockchain/reactor/AdjustPegPanel";
import { useNetworkGuard } from "@/lib/hooks/useNetworkGuard";
import { GluonStats } from "@/lib/components/blocks/dashboard/GluonStats";
import { ProtonAPYBadge } from "@/lib/components/blocks/dashboard/ProtonAPYBadge";
import { GluonExplainer } from "@/lib/components/blocks/dashboard/GluonExplainer";
import { ReserveRatioChart } from "@/lib/components/blocks/dashboard/ReserveRatioChart";
import { GaucYieldChart } from "@/lib/components/blocks/dashboard/GaucYieldChart";
import { CumulativeFeesChart } from "@/lib/components/blocks/dashboard/CumulativeFeesChart";
import { GaucLeverageChart } from "@/lib/components/blocks/dashboard/GaucLeverageChart";
import { SEO } from "@/lib/components/layout/SEO";
import { tokenConfig } from "@/config/tokenConfig";
import { motion } from "framer-motion";

export default function ReactorDashboard() {
  const { blocked: networkBlocked } = useNetworkGuard();

  return (
    <>
      <SEO
        title="Reactor Dashboard"
        description="Monitor Gluon reactor health, peg prices, reserves, and transmutation volume in real time."
        keywords={`Gluon Dashboard, DeFi Stats, ${tokenConfig.stableAsset.symbol} Price, ${tokenConfig.volatileAsset.symbol} Price, ${tokenConfig.peg.type} Price, Ergo DeFi`}
      />
      <PageLayout>
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: "easeOut" }}
          className="space-y-6"
        >
          <div className="flex flex-col gap-4">
            <AdjustPegPanel networkBlocked={networkBlocked} />
            <GluonStats />
            <ProtonAPYBadge />
          </div>

          <ReserveRatioChart />
          <GaucYieldChart />
          <CumulativeFeesChart />
          <GaucLeverageChart />

          <GluonExplainer />
        </motion.div>
      </PageLayout>
    </>
  );
}
