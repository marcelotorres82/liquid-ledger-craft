import { useLocation, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { Home, TrendingUp, TrendingDown, PiggyBank, BarChart3 } from "lucide-react";
import { cn } from "@/lib/utils";
import { sparkleTransition } from "@/lib/motion";

const tabs = [
  { path: "/", icon: Home, label: "Início" },
  { path: "/income", icon: TrendingUp, label: "Receitas" },
  { path: "/expenses", icon: TrendingDown, label: "Despesas" },
  { path: "/savings", icon: PiggyBank, label: "Caixinhas" },
  { path: "/analytics", icon: BarChart3, label: "Análise" },
];

const FloatingTabBar = () => {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <div className="floating-tab-wrap fixed left-1/2 -translate-x-1/2 z-50 px-4 w-full max-w-lg transition-opacity duration-200 [bottom:calc(1rem+env(safe-area-inset-bottom,0px))]">
      <motion.div
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={sparkleTransition}
        className="mx-auto w-full min-[400px]:w-fit"
      >
        <div className="liquid-nav-shell rounded-3xl px-1.5 py-1.5 min-[400px]:px-2 min-[400px]:py-2 flex items-center justify-between gap-0.5 min-[400px]:gap-1 max-w-full">
          {tabs.map((tab) => {
            const isActive =
              tab.path === '/' ? location.pathname === '/' : location.pathname.startsWith(tab.path);
            return (
              <button
                key={tab.path}
                onClick={() => navigate(tab.path)}
                aria-label={tab.label}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "relative flex-1 min-[400px]:flex-none min-w-[44px] min-h-[44px] flex flex-col items-center justify-center gap-1 px-2 min-[400px]:px-4 py-2 rounded-2xl transition-all duration-300 tap-highlight-none",
                  isActive ? "liquid-nav-item-active text-foreground" : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
                )}
              >
                <tab.icon className="h-5 w-5" />
                <span className="w-full truncate text-center text-[10px] font-medium">
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </motion.div>
    </div>
  );
};

export default FloatingTabBar;
