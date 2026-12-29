"use client";

import { useEffect, useState } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import {
  EDITOR_PREFERENCES_EVENT,
  readEditorPreferences,
  writeEditorPreferences,
  type EditorTheme,
} from "@/lib/client/editor-preferences";
import styles from "./settings-panel.module.css";

export function SettingsPanel() {
  const [theme, setTheme] = useState<EditorTheme>("light");
  const [status, setStatus] = useState("Preferensi disimpan pada browser ini.");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      try {
        setTheme(readEditorPreferences(window.localStorage).theme);
        setStatus("Preferensi disimpan pada browser ini.");
      } catch {
        setStatus("Penyimpanan browser tidak tersedia. Pilihan hanya berlaku selama sesi.");
      } finally {
        setReady(true);
      }
    }, 0);
    return () => window.clearTimeout(handle);
  }, []);

  function chooseTheme(nextTheme: EditorTheme) {
    setTheme(nextTheme);
    try {
      const saved = writeEditorPreferences(window.localStorage, { theme: nextTheme });
      if (!saved) {
        setStatus("Tema berubah untuk sesi ini, tetapi browser menolak penyimpanan.");
        return;
      }
      window.dispatchEvent(new Event(EDITOR_PREFERENCES_EVENT));
      setStatus("Tema berhasil disimpan pada browser ini.");
    } catch {
      setStatus("Tema berubah untuk sesi ini, tetapi penyimpanan browser tidak tersedia.");
    }
  }

  return (
    <div className={styles.panel}>
      <section className={styles.section} aria-labelledby="appearance-title">
        <div className={styles.sectionHeading}>
          <span className={styles.eyebrow}>PREFERENSI EDITOR</span>
          <h2 id="appearance-title">Tampilan</h2>
          <p>Pilih tema untuk editor MindMap Pro. Pengaturan ini tersimpan secara lokal di browser dan tidak disinkronkan ke cloud.</p>
        </div>

        <fieldset className={styles.choices} disabled={!ready}>
          <legend className={styles.legend}>Tema editor</legend>
          <label className={theme === "light" ? styles.choiceSelected : styles.choice}>
            <input
              type="radio"
              name="editor-theme"
              value="light"
              checked={theme === "light"}
              onChange={() => chooseTheme("light")}
            />
            <span className={styles.choiceIcon}><Sun size={20} aria-hidden="true" /></span>
            <span className={styles.choiceCopy}>
              <strong>Terang</strong>
              <small>Tampilan terang untuk penggunaan sehari-hari.</small>
            </span>
            {theme === "light" ? <Check className={styles.check} size={17} aria-label="Dipilih" /> : null}
          </label>
          <label className={theme === "dark" ? styles.choiceSelected : styles.choice}>
            <input
              type="radio"
              name="editor-theme"
              value="dark"
              checked={theme === "dark"}
              onChange={() => chooseTheme("dark")}
            />
            <span className={styles.choiceIcon}><Moon size={20} aria-hidden="true" /></span>
            <span className={styles.choiceCopy}>
              <strong>Gelap</strong>
              <small>Kontras lebih rendah untuk lingkungan minim cahaya.</small>
            </span>
            {theme === "dark" ? <Check className={styles.check} size={17} aria-label="Dipilih" /> : null}
          </label>
        </fieldset>

        <p className={styles.status} role="status"><Monitor size={14} aria-hidden="true" /> {status}</p>
      </section>

      <section className={styles.info} aria-labelledby="privacy-title">
        <h3 id="privacy-title">Penyimpanan dan privasi</h3>
        <ul>
          <li>Preferensi tema disimpan pada local storage browser ini.</li>
          <li>Pengaturan tidak mengubah isi mind map, draft, atau revisi cloud.</li>
          <li>Browser atau perangkat lain memiliki preferensi masing-masing.</li>
          <li>Menghapus data situs dapat menghapus preferensi lokal ini.</li>
        </ul>
      </section>
    </div>
  );
}
