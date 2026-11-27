import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";

export type Role = "admin" | "front_desk" | "clinician" | "coordinator" | "leader";

export const ROLE_LABEL: Record<Role, string> = {
  admin: "Admin", front_desk: "Front Desk", clinician: "Doctor", coordinator: "Care coordinator", leader: "Leadership",
};
export interface User {
  id: number;
  email: string;
  username: string;
  first_name: string | null;
  last_name: string | null;
  must_change_password: boolean;
  full_name: string;
  role: Role;
  department_id: number | null;
  department_name: string | null;
  is_senior: boolean;
  tour_completed: boolean;
}

interface AuthState {
  user: User | null;
  loading: boolean;
  /** `identifier` is a username or an email address. */
  login: (identifier: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (current: string, next: string) => Promise<void>;
  /** Record that the first-login guide was finished or skipped (server-side, per user). */
  setTourCompleted: (completed: boolean) => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api<{ user: User }>("/api/auth/me")
      .then((r) => setUser(r.user))
      .catch((e) => {
        if (!(e instanceof ApiError && e.status === 401)) console.error(e);
      })
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(async (identifier: string, password: string) => {
    const r = await api<{ user: User }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: identifier, password }),
    });
    setUser(r.user);
  }, []);

  const changePassword = useCallback(async (current: string, next: string) => {
    const r = await api<{ user: User }>("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ current_password: current, new_password: next }),
    });
    setUser(r.user);
  }, []);

  const logout = useCallback(async () => {
    await api("/api/auth/logout", { method: "POST" });
    setUser(null);
  }, []);

  const setTourCompleted = useCallback(async (completed: boolean) => {
    const r = await api<{ user: User }>("/api/auth/tour", {
      method: "POST",
      body: JSON.stringify({ completed }),
    });
    setUser(r.user);
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, changePassword, setTourCompleted }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}
