import { clsx, type ClassValue } from "clsx";
import type React from "react";
import { twMerge } from "tailwind-merge";
import type { UserRole } from "@/types/api";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatInt(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "0";
  const num = typeof value === "number" ? value : Number(value);
  if (Number.isNaN(num)) return "0";
  return new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 0,
  }).format(Math.round(num));
}

export function formatQty(value: string | number | null | undefined, unit?: string): string {
  if (value === null || value === undefined || value === "") return `0${unit ? ` ${unit}` : ""}`;
  const num = typeof value === "number" ? value : Number(value);
  if (Number.isNaN(num)) return `0${unit ? ` ${unit}` : ""}`;
  const formatted = new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  }).format(num);
  return unit ? `${formatted} ${unit}` : formatted;
}

export function formatDecimalInput(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const num = typeof value === "number" ? value : Number(String(value).replace(",", "."));
  if (Number.isNaN(num)) return "";
  return String(Math.round(num * 1000) / 1000);
}

export function blockNonIntegerKeys(e: React.KeyboardEvent<HTMLInputElement>): void {
  if ([".", ",", "-", "+", "e", "E"].includes(e.key)) {
    e.preventDefault();
  }
}

export function sanitizeIntegerInput(raw: string): string {
  const digits = raw.replace(/[^0-9]/g, "");
  if (!digits) return "";
  return String(parseInt(digits, 10));
}

export function formatDushanbeTimeShort(iso: string): string {
  try {
    const dt = new Date(iso);
    return new Intl.DateTimeFormat("ru-RU", {
      timeZone: "Asia/Dushanbe",
      hour: "2-digit",
      minute: "2-digit",
    }).format(dt);
  } catch {
    return iso;
  }
}

export function formatDushanbeDateShort(iso: string): string {
  try {
    const dt = new Date(iso);
    return new Intl.DateTimeFormat("ru-RU", {
      timeZone: "Asia/Dushanbe",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(dt);
  } catch {
    return iso;
  }
}

export function formatProductionDate(raw: string | null | undefined): string {
  if (!raw) return "—";
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim());
  if (isoMatch) {
    return `${isoMatch[3]}.${isoMatch[2]}.${isoMatch[1]}`;
  }
  return formatDushanbeDateShort(raw);
}

export function formatDushanbeDateTime(iso: string): string {
  try {
    const dt = new Date(iso);
    return new Intl.DateTimeFormat("ru-RU", {
      timeZone: "Asia/Dushanbe",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(dt);
  } catch {
    return iso;
  }
}

export function nowDushanbeLocalInput(): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Dushanbe",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(now);

  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

export const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: "Главный администратор",
  DIRECTOR: "Директор",
  MANAGER: "Начальник склада",
  OPERATOR: "Оператор",
};

export function pluralizeRu(n: number, forms: [string, string, string]): string {
  const absN = Math.abs(n) % 100;
  const mod10 = absN % 10;
  if (absN > 10 && absN < 20) return forms[2];
  if (mod10 === 1) return forms[0];
  if (mod10 >= 2 && mod10 <= 4) return forms[1];
  return forms[2];
}
