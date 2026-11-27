import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Loader2, Moon, Sun } from "lucide-react";
import { useTheme } from "../../theme";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
}

const VARIANT_CLS: Record<ButtonVariant, string> = {
  primary:
    "bg-[image:var(--role-gradient)] text-white border-transparent shadow-sm hover:brightness-105 hover:-translate-y-0.5 hover:shadow-lift",
  secondary:
    "bg-surface text-ink border-[color:var(--line-strong)] hover:bg-surface-2 hover:border-role",
  ghost: "bg-transparent text-ink-2 border-transparent hover:bg-surface-2 hover:text-ink",
  danger:
    "bg-[var(--red-soft)] text-[var(--red-text)] border-[var(--red-border)] hover:bg-[#D92D20] hover:text-white hover:border-[#D92D20]",
};

const SIZE_CLS: Record<ButtonSize, string> = {
  sm: "px-2.5 py-1.5 text-xs rounded-lg gap-1.5",
  md: "px-3.5 py-2 text-sm rounded-xl gap-2",
  lg: "px-5 py-2.5 text-sm rounded-xl gap-2",
};

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  icon,
  children,
  className = "",
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center font-semibold border transition-all duration-150 whitespace-nowrap disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-role focus-visible:ring-offset-2 ${VARIANT_CLS[variant]} ${SIZE_CLS[size]} ${className}`}
      {...rest}
    >
      {loading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
}

export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, toggleTheme } = useTheme();
  const dark = theme === "dark";
  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      title={dark ? "Switch to light mode" : "Switch to dark mode"}
      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[color:var(--line-strong)] bg-surface text-ink text-xs font-semibold hover:bg-surface-2 hover:border-role transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-role"
    >
      {dark ? <Sun className="w-4 h-4 text-amber-400" aria-hidden="true" /> : <Moon className="w-4 h-4 text-emerald-600" aria-hidden="true" />}
      {!compact && <span>{dark ? "Light" : "Dark"}</span>}
    </button>
  );
}

export function Avatar({ name, size = "md" }: { name: string; size?: "sm" | "md" | "lg" }) {
  const parts = name.trim().split(/\s+/);
  const initials = ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? parts[0]?.[1] ?? "")).toUpperCase() || "CG";
  const dims = size === "sm" ? "w-7 h-7 text-xs" : size === "lg" ? "w-11 h-11 text-sm" : "w-9 h-9 text-xs";
  return (
    <span
      aria-hidden="true"
      className={`${dims} rounded-full inline-flex items-center justify-center font-bold text-white bg-[image:var(--role-gradient)] ring-2 ring-role-soft shrink-0 select-none`}
    >
      {initials}
    </span>
  );
}
