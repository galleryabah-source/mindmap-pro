"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { createClient } from "@/lib/supabase/client";
import styles from "./login.module.css";

type Mode = "sign-in" | "sign-up";

export function LoginForm({ initialMode = "sign-in", authConfigured = true }: { initialMode?: Mode; authConfigured?: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!authConfigured) {
      setError("Login dan pendaftaran belum diaktifkan. Administrator perlu menghubungkan project Supabase MindMap Pro terlebih dahulu.");
      return;
    }
    setMessage("");
    setError("");

    // The trusted server-side signup endpoint and verified proxy identity
    // adapter are not enabled yet. Never fall back to client-controlled
    // user_metadata for MindMap provisioning.
    if (mode === "sign-up") {
      setError("Pendaftaran cloud sementara ditutup sampai jalur signup server-side dan verifikasi keamanan selesai. Silakan gunakan akun yang sudah tersedia untuk masuk.");
      return;
    }

    setBusy(true);

    try {
      const supabase = createClient();
      if (mode === "sign-in") {
        const { error: authError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (authError) throw authError;
        router.replace("/dashboard");
        router.refresh();
        return;
      }

      // Signup is intentionally server-only and remains disabled until the
      // trusted signup route and proxy adapter pass their security gates.
    } catch (cause) {
      setError(cause instanceof Error
        ? cause.message
        : "Autentikasi tidak dapat diselesaikan. Periksa konfigurasi Supabase.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="login-title">
        <Link className={styles.brand} href="/dashboard">MindMap <span>Pro</span></Link>
        <p className={styles.eyebrow}>VISUAL KNOWLEDGE STUDIO</p>
        <h1 id="login-title">{mode === "sign-in" ? "Selamat datang kembali" : "Buat akun MindMap Pro"}</h1>
        <p className={styles.description}>
          {mode === "sign-in"
            ? "Masuk untuk mengakses workspace cloud Anda."
            : "Daftarkan akun untuk mulai menggunakan workspace cloud."}
        </p>

        <form className={styles.form} onSubmit={submit}>
          <label htmlFor="auth-email">Email</label>
          <input
            id="auth-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <label htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            type="password"
            autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
            minLength={8}
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          {error ? <p className={styles.error} role="alert">{error}</p> : null}
          {message ? <p className={styles.message} role="status">{message}</p> : null}
          {!authConfigured ? <p className={styles.error} role="alert">Autentikasi cloud belum dikonfigurasi. Editor lokal tetap dapat digunakan, tetapi akun dan workspace cloud belum bisa dibuat.</p> : null}
          {mode === "sign-up" ? (
            <p className={styles.error} role="status">
              Pendaftaran cloud sementara dinonaktifkan selama penguatan keamanan autentikasi.
            </p>
          ) : null}
          <button className={styles.submit} type="submit" disabled={busy || !authConfigured || mode === "sign-up"}>
            {busy ? "Memproses…" : mode === "sign-in" ? "Masuk" : "Daftar"}
          </button>
        </form>

        <p className={styles.switch}>
          {mode === "sign-in" ? "Belum memiliki akun?" : "Sudah memiliki akun?"}{" "}
          <button
            type="button"
            onClick={() => {
              setMode(mode === "sign-in" ? "sign-up" : "sign-in");
              setError("");
              setMessage("");
            }}
          >
            {mode === "sign-in" ? "Daftar" : "Masuk"}
          </button>
        </p>
        <Link className={styles.back} href="/">Kembali ke editor lokal</Link>
      </section>
    </main>
  );
}
