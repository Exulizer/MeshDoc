# MeshDoc

[![Version](https://img.shields.io/badge/version-2.4.0-blue.svg?style=flat-square)](https://github.com/Exulizer/MeshDoc)
[![License](https://img.shields.io/badge/License-Source--Available-yellow.svg?style=flat-square)](LICENSE)
[![Zero-Upload](https://img.shields.io/badge/Privacy-Zero--Upload-green.svg?style=flat-square)](https://www.meshdoc.de/)

<p align="center">
  <img src="og-image.jpg" alt="MeshDoc: 3D-Netze prüfen und reparieren" width="100%" />
</p>

3D-Netze im Browser prüfen, reparieren und für den Druck vorbereiten. Alles läuft lokal. Deine Dateien verlassen den Rechner nie.

Online: [meshdoc.de](https://www.meshdoc.de/) | English: [meshdoc.de/en](https://www.meshdoc.de/en/)

## Was MeshDoc kann

- **Prüfen:** offene Kanten, Non-Manifold, entartete Dreiecke, invertierte Normalen, Volumen, Fläche, Überhänge, Wandstärke, Selbstüberschneidung.
- **Reparieren:** Löcher schließen, Normalen ausrichten, Vertices verschweißen, Selbstüberschneidung lokal beheben.
- **Bearbeiten:** Teile auswählen, verschieben, löschen oder vereinigen. Skalieren (auch mm in Zoll), Maßkorrektur, Aushöhlen, Wandstärke verstärken, Bohren, Glätten, Dezimieren, Spiegeln, Auto ausrichten.
- **Messen:** Längen entlang Kante und Kontur, Radien, Durchmesser, Innenmaße in der Schichtansicht.
- **Teilen (Beta):** Große Modelle fürs kleine Druckbett schneiden. Ebene in beliebigem Winkel, Vorschläge oder von Hand. Gerade Schnitte rasten auf der nächsten Wandfläche ein, damit am Stoß keine Stufe entsteht. Verbinder: Eckverbindung, Dübel, Einpressmuttern, Zapfen und Loch, Überlappung, Nut und Feder, Schnapper, Zinken.
- **Exportieren:** Binär-STL, ASCII-STL, 3MF, OBJ. Dazu ein PDF-Änderungsbericht mit jedem Bearbeitungsschritt.

Der Export enthält immer den aktuellen, bearbeiteten Stand. Reine Anzeigen, Vorschauen und Regler ändern den Export nicht.

## Datenschutz

- Kein Upload. Die Verarbeitung läuft vollständig im Browser.
- Keine fremden Server, keine CDNs, keine Google Fonts. Alle Bibliotheken liegen unter `assets/vendor/`.
- Das einzige Backend ist `contact.php` für das Kontaktformular. Es hat einen Honeypot gegen Spam und eine Begrenzung pro IP (1 Anfrage je 10 Sekunden, 5 je Stunde).
- Filament-Rechner: Gewicht in Gramm und Länge in Metern für PLA, PETG, ABS, TPU, PC und Nylon, mit einstellbarer Füllung.

## Technik

- Reines JavaScript mit nativen ES-Modulen. Kein Build-Schritt für die App selbst.
- [Three.js](https://threejs.org/) für die Ansicht, [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) für Strahlenabfragen, [Manifold](https://github.com/elalish/manifold) (WebAssembly) für boolesche Operationen, JSZip für 3MF.
- Zweisprachig (Deutsch und Englisch) über `assets/js/i18n-de.js` und `assets/js/i18n-en.js`.
- Auslieferung über Apache. Die Datei `.htaccess` setzt Sicherheits-Header, MIME-Typen und Caching.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `index.html`, `en/`, `split/`, `en/split/` | Die vier Seiten (Reparatur und Teilen, Deutsch und Englisch) |
| `assets/js/` | App-Module, Werkzeuge und Worker |
| `assets/css/` | Styles |
| `assets/vendor/` | Selbst gehostete Bibliotheken |
| `wissen/`, `anleitungen/` | Ratgeber und Anleitungen |
| `scripts/` | Build- und Prüfskripte |
| `tests/` | Engine-Tests und Smoke-Test |
| `version.txt` | Build-Nummer |

## Lokal testen

```bash
python3 serve_local.py   # http://127.0.0.1:8080/
```

Weitere Hinweise stehen in `LOKAL-TESTEN.md`.

Nach Änderungen an Seiten oder Texten:

```bash
node scripts/build_pages.mjs      # erzeugt die Seiten en/, split/ und en/split/
python3 scripts/check_build.py    # prüft Versions-Tokens und Build-Nummer
python3 tests/smoke.py            # Smoke-Test (Server auf Port 8080 nötig)
```

## Änderungen einspielen (ZIP)

Änderungen kommen als ZIP mit den geänderten Dateien samt Ordnerstruktur.

1. ZIP im Browser in den Ordner `incoming/` hochladen und committen.
2. Die GitHub Action `ZIP entpacken` (`.github/workflows/unzip.yml`) entpackt sie an die richtigen Stellen, committet als `zip-bot` und löscht die ZIP.
3. Mehrere ZIPs werden nach Namen sortiert nacheinander entpackt. Gleichnamige Dateien werden überschrieben, gelöscht wird nichts.

Der Stand der Seite steht in `version.txt`. Die Action prüft die Pfade und schreibt nie nach `.git`, `.github` oder `incoming`.

## Veröffentlichen

Die Seite läuft auf Hetzner Webhosting mit Apache. Das Repo ist die Quelle, der Server wird getrennt befüllt:

1. Per SFTP (konsoleH oder VPS) alle Dateien in das Hauptverzeichnis der Domain legen, zum Beispiel `public_html/`.
2. `.htaccess` mit hochladen. Sie setzt Sicherheits-Header, CSP (mit `wasm-unsafe-eval` für Manifold), MIME-Typen, Caching und die Weiterleitung auf `https://www.meshdoc.de/`.
3. `contact.php` läuft ohne weitere Einrichtung.

Die Action im Repo aktualisiert nur GitHub, nicht den Server.

## Lizenz

MeshDoc ist quelloffen einsehbar, aber nicht frei. Du darfst es privat und gewerblich benutzen, um Modelle zu prüfen und zu reparieren. Kopieren, erneutes Veröffentlichen und Weitergabe sind nicht erlaubt. Maßgeblich ist der Text in [LICENSE](LICENSE).

Copyright (c) 2026 Sven Harzer, [svender3d.de](https://www.svender3d.de)

---

# MeshDoc (English)

Check, repair and prepare 3D meshes for printing in your browser. Everything runs locally. Your files never leave your computer.

- **Check:** open edges, non-manifold, degenerate triangles, flipped normals, volume, area, overhangs, wall thickness, self-intersection.
- **Repair:** close holes, orient normals, weld vertices, fix self-intersections locally.
- **Edit:** select, move, delete or merge parts. Scale, size correction, hollow, thicken walls, drill, smooth, decimate, mirror, auto orient.
- **Measure:** lengths along edges and contours, radii, diameters, inner sizes in the layer view.
- **Split (beta):** cut models and rejoin them with connectors.
- **Export:** binary STL, ASCII STL, 3MF, OBJ, plus a PDF change report.

No upload, no third party servers, no CDNs. Run it locally with `python3 serve_local.py`.

The source is viewable, but the software is not free to copy or redistribute. See [LICENSE](LICENSE).
