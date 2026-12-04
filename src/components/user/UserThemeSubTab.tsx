import React from 'react';
import { CheckCircle2, Moon, Sun } from 'lucide-react';
import faixaSeguraLogoImg from '../../assets/images/faixasegura_pwa_logo_1794821062754.webp';

export interface UserThemeSubTabProps {
  darkMode: boolean;
  onToggleDarkMode: (nextDark: boolean) => void;
}

export const UserThemeSubTab: React.FC<UserThemeSubTabProps> = ({
  darkMode,
  onToggleDarkMode,
}) => {
  return (
    <div
      data-testid="user-theme-settings-panel"
      className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
    >
      <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] p-5 space-y-5">
        <div className="pb-3 border-b border-slate-200 dark:border-[#263248] space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Preferência guardada automaticamente neste dispositivo ·{' '}
            <span className="font-semibold text-slate-900 dark:text-white">
              {darkMode ? 'Modo Escuro ativo' : 'Modo Solar (Claro) ativo'}
            </span>
          </div>
          <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
            Tema da Aplicação &amp; Modo Escuro
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Escolha entre o Modo Escuro para trabalho em gabinete, vigia noturna e menor fadiga
            ocular, ou o Modo Solar de alto contraste para leitura direta no terreno sob sol intenso.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <button
            type="button"
            data-testid="theme-select-light-btn"
            aria-pressed={!darkMode}
            onClick={() => onToggleDarkMode(false)}
            className={`text-left rounded-xl p-4 border space-y-2.5 min-h-[124px] flex flex-col justify-between ${
              !darkMode
                ? 'border-[#14532D] dark:border-[#22C55E] bg-slate-50 dark:bg-[#0B0F17]'
                : 'border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] hover:border-slate-400 dark:hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <Sun className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />
                Modo Solar (Claro)
              </span>
              <span
                className={`inline-flex items-center gap-1 text-xs font-semibold ${
                  !darkMode
                    ? 'text-[#14532D] dark:text-[#22C55E]'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {!darkMode && <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}
                {!darkMode ? 'Ativo' : 'Selecionar'}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Fundo claro de elevada luminância otimizado para inspeção de faixas no exterior sob
              luz solar direta.
            </p>
          </button>

          <button
            type="button"
            data-testid="theme-select-dark-btn"
            aria-pressed={darkMode}
            onClick={() => onToggleDarkMode(true)}
            className={`text-left rounded-xl p-4 border space-y-2.5 min-h-[124px] flex flex-col justify-between ${
              darkMode
                ? 'border-[#14532D] dark:border-[#22C55E] bg-slate-50 dark:bg-[#0B0F17]'
                : 'border-slate-300 dark:border-[#263248] bg-white dark:bg-[#161E2E] hover:border-slate-400 dark:hover:border-slate-600'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <Moon className="w-4 h-4 text-sky-400 shrink-0" aria-hidden="true" />
                Modo Escuro (Noite)
              </span>
              <span
                className={`inline-flex items-center gap-1 text-xs font-semibold ${
                  darkMode
                    ? 'text-[#14532D] dark:text-[#22C55E]'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {darkMode && <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}
                {darkMode ? 'Ativo' : 'Selecionar'}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Superfícies ardósia escura (#0B0F17 / #161E2E) com compensação ótica para conforto
              noturno e autonomia em ecrãs OLED.
            </p>
          </button>
        </div>

        <div className="pt-4 border-t border-slate-200 dark:border-[#263248] flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-slate-900 dark:text-white">
              Alternar Modo Escuro Imediatamente
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Aplica-se a todas as vistas (Hoje, Mapa &amp; Faixas, Prestadores e Área do Utilizador).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="toggle-dark-mode-setting-btn"
              onClick={() => onToggleDarkMode(!darkMode)}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-[#14532D] dark:bg-[#22C55E] text-white dark:text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {darkMode ? (
                <>
                  <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                  Mudar para Modo Solar
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                  Ativar Modo Escuro
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
                  onToggleDarkMode(window.matchMedia('(prefers-color-scheme: dark)').matches);
                }
              }}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#263248] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Sincronizar com Sistema
            </button>
          </div>
        </div>
      </section>

      <section className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#161E2E] border border-slate-300 dark:border-[#263248] overflow-hidden">
        <div className="h-44 w-full bg-slate-100 dark:bg-[#0B0F17] border-b border-slate-200 dark:border-[#263248] flex flex-col items-center justify-center gap-2.5 p-4">
          <div className="w-20 h-20 rounded-2xl bg-[#14532D] border border-[#22C55E]/40 overflow-hidden flex items-center justify-center">
            <img
              src={faixaSeguraLogoImg}
              alt="Ícone PWA FaixaSegura com perímetros geométricos"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
              onError={(e) => {
                e.currentTarget.classList.add('hidden');
              }}
            />
          </div>
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
            Ícone PWA FaixaSegura · Limites Geométricos SGIFR
          </span>
        </div>
        <div className="p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Identidade Visual &amp; Calibração Cromática (WCAG AA)
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            As cores semânticas oficiais do semáforo IPMA (RCM 1–5) e as faixas concêntricas de
            0–2 m, 2–10 m e 10–50 m/100 m mantêm contraste mínimo de 4.5:1 tanto em Modo Solar
            como em Modo Escuro.
          </p>
        </div>
      </section>
    </div>
  );
};
