import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Eye, EyeOff, LogOut, MoonStar, SunMedium } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getMonthName, getShortMonthName } from '@/lib/format';
import { useFinanceStore } from '@/store/financeStore';
import { useUIStore } from '@/store/uiStore';
import { setSheetOpenState } from '@/lib/sheetState';
import { sparkleTransition } from '@/lib/motion';

interface PageContainerProps {
  children: React.ReactNode;
  title?: string;
  titleNode?: React.ReactNode;
  subtitle?: string;
  className?: string;
  onLogout: () => void;
  centerHeading?: boolean;
  hideMonthPicker?: boolean;
}

const PageContainer = ({
  children,
  title,
  titleNode,
  subtitle,
  className,
  onLogout,
  centerHeading = false,
  hideMonthPicker = false,
}: PageContainerProps) => {
  const currentMonth = useFinanceStore((state) => state.currentMonth);
  const currentYear = useFinanceStore((state) => state.currentYear);
  const setPeriod = useFinanceStore((state) => state.setPeriod);
  const changeMonth = useFinanceStore((state) => state.changeMonth);
  const isLoadingData = useFinanceStore((state) => state.isLoadingData);
  const theme = useUIStore((state) => state.theme);
  const toggleTheme = useUIStore((state) => state.toggleTheme);
  const privacyMode = useUIStore((state) => state.privacyMode);
  const togglePrivacy = useUIStore((state) => state.togglePrivacy);
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState(currentYear);

  useEffect(() => {
    if (!monthPickerOpen) return;
    setPickerYear(currentYear);
  }, [monthPickerOpen, currentYear]);

  useEffect(() => {
    if (!monthPickerOpen) return;
    setSheetOpenState(true);
    return () => {
      setSheetOpenState(false);
    };
  }, [monthPickerOpen]);

  const handleSelectMonth = async (month: number) => {
    await setPeriod(month, pickerYear);
    setMonthPickerOpen(false);
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={sparkleTransition}
      className={cn('min-h-screen safe-pb-nav px-4 safe-pt max-w-lg md:max-w-2xl lg:max-w-3xl mx-auto', className)}
    >
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={sparkleTransition}
        className="mb-8"
      >
        <div
          className={cn(
            'mb-4 gap-3',
            centerHeading
              ? 'grid grid-cols-[1fr_auto] min-[400px]:grid-cols-[94px_1fr_auto] items-center'
              : 'flex items-start justify-between'
          )}
        >
          {centerHeading && <div aria-hidden className="hidden min-[400px]:block w-[94px] h-1" />}

          <div className={cn('min-w-0 break-words', centerHeading && 'min-[400px]:text-center')}>
            {titleNode ?? (title ? <h1 className="text-large-title text-foreground">{title}</h1> : null)}
            {subtitle && <p className="text-subhead text-muted-foreground mt-1">{subtitle}</p>}
          </div>

          <div className="flex items-center gap-2 justify-self-end">
            <button
              type="button"
              onClick={togglePrivacy}
              className="w-11 h-11 rounded-2xl glass-card-static flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors tap-highlight-none"
              aria-label={privacyMode ? 'Mostrar valores' : 'Ocultar valores'}
            >
              {privacyMode ? <Eye className="w-5 h-5" /> : <EyeOff className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              className="w-11 h-11 rounded-2xl glass-card-static flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors tap-highlight-none"
              aria-label={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'}
            >
              {theme === 'dark' ? <SunMedium className="w-5 h-5" /> : <MoonStar className="w-5 h-5" />}
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="w-11 h-11 rounded-2xl glass-card-static flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors tap-highlight-none"
              aria-label="Sair"
            >
              <LogOut className="w-5 h-5" />
            </button>
          </div>
        </div>

        {!hideMonthPicker && (
          <div className="glass-card-static rounded-3xl p-1.5 flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => changeMonth(-1)}
              disabled={isLoadingData}
              className="w-10 h-10 flex items-center justify-center rounded-xl bg-secondary/40 text-muted-foreground hover:bg-secondary hover:text-foreground tap-highlight-none transition-colors"
              aria-label="Mês anterior"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setMonthPickerOpen(true)}
              className="flex-1 rounded-xl px-3 py-2 bg-secondary/55 border border-border/70 flex flex-col items-center justify-center gap-0.5 tap-highlight-none hover:bg-secondary/75 transition-colors"
              aria-label="Selecionar mês"
            >
              <div className="flex items-center gap-2">
                <CalendarDays className="w-3.5 h-3.5 text-muted-foreground" />
                <p className="text-caption font-bold text-foreground leading-tight tracking-wide">
                  {getMonthName(currentMonth).toUpperCase()} {currentYear}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => changeMonth(1)}
              disabled={isLoadingData}
              className="w-10 h-10 flex items-center justify-center rounded-xl bg-secondary/40 text-muted-foreground hover:bg-secondary hover:text-foreground tap-highlight-none transition-colors"
              aria-label="Próximo mês"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>
        )}
      </motion.div>

      {children}

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {monthPickerOpen && (
              <>
                <motion.button
                  type="button"
                  aria-label="Fechar seletor de mês"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={() => setMonthPickerOpen(false)}
                  className="fixed inset-0 bg-foreground/18 backdrop-blur-sm z-50"
                />

                <motion.div
                  initial={{ y: 24, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  exit={{ y: 20, opacity: 0 }}
                  transition={sparkleTransition}
                  className="fixed inset-0 flex items-center justify-center z-[60] p-4 pointer-events-none [&>*]:pointer-events-auto"
                >
                  <div className="glass-card w-full max-w-md p-5 sm:p-6 max-h-full overflow-y-auto">
                    <div className="flex items-center justify-between mb-6">
                      <button
                        type="button"
                        onClick={() => setPickerYear((year) => year - 1)}
                        className="w-12 h-12 rounded-2xl glass-card flex items-center justify-center text-foreground hover:bg-secondary/80 tap-highlight-none"
                        aria-label="Ano anterior"
                      >
                        <ChevronLeft className="w-6 h-6" />
                      </button>

                      <p className="text-title-2 font-semibold text-foreground">{pickerYear}</p>

                      <button
                        type="button"
                        onClick={() => setPickerYear((year) => year + 1)}
                        className="w-12 h-12 rounded-2xl glass-card flex items-center justify-center text-foreground hover:bg-secondary/80 tap-highlight-none"
                        aria-label="Próximo ano"
                      >
                        <ChevronRight className="w-6 h-6" />
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                      {Array.from({ length: 12 }, (_, index) => {
                        const month = index + 1;
                        const active = month === currentMonth && pickerYear === currentYear;

                        return (
                          <button
                            type="button"
                            key={`month-${month}`}
                            disabled={isLoadingData}
                            onClick={() => handleSelectMonth(month)}
                            className={cn(
                              'rounded-2xl px-4 py-4 text-subhead font-medium tap-highlight-none transition-all',
                              active
                                ? 'bg-foreground text-background font-semibold'
                                : 'bg-secondary/60 text-foreground hover:bg-secondary'
                            )}
                          >
                            {getShortMonthName(month)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </motion.div>
              </>
            )}
          </AnimatePresence>,
          document.body
        )}
    </motion.div>
  );
};

export default PageContainer;
