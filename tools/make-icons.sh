#!/usr/bin/env bash
# tools/make-icons.sh — (re)decoupe un logo en icones d'extension.
#
# Le logo source est TOUJOURS cherche dans ui/logo/. Les icones sont ecrites
# dans ui/icons/ (16/32/48/96/128 pour l'extension + 256/512 pour le store).
#
# Usage :
#   bash tools/make-icons.sh [nom-du-logo] [geometrie-de-recadrage]
#   npm run make:icons -- [nom-du-logo] [geometrie-de-recadrage]
#
#   nom-du-logo         defaut = logo.png (relatif a ui/logo/)
#   geometrie           optionnel, format ImageMagick "LxH+X+Y"
#                       (ex. 640x640+368+64). Si absent : recadrage carre
#                       CENTRE automatique (cote = plus petite dimension).
#
# Exemples :
#   bash tools/make-icons.sh                       # ui/logo/logo.png, carre centre
#   bash tools/make-icons.sh mon-logo.png          # autre fichier, carre centre
#   bash tools/make-icons.sh logo.png 640x640+368+64   # recadrage manuel
#
# Apres coup : lance `npm run build:ext` pour reassembler dist/chrome & dist/firefox.
set -euo pipefail

LOGO_NAME="${1:-logo.png}"
CROP="${2:-}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/ui/logo/$LOGO_NAME"
OUT="$ROOT/ui/icons"
SIZES=(16 32 48 96 128 256 512)

command -v convert >/dev/null 2>&1 || { echo "Erreur : ImageMagick (convert) introuvable." >&2; exit 1; }
[ -f "$SRC" ] || { echo "Erreur : logo introuvable : $SRC" >&2; exit 1; }

# Recadrage carre centre automatique si aucune geometrie fournie.
if [ -z "$CROP" ]; then
  read -r W H < <(identify -format "%w %h" "$SRC")
  SIDE=$(( W < H ? W : H ))
  X=$(( (W - SIDE) / 2 ))
  Y=$(( (H - SIDE) / 2 ))
  CROP="${SIDE}x${SIDE}+${X}+${Y}"
  echo "Recadrage carre centre auto : $CROP (source ${W}x${H})"
else
  echo "Recadrage manuel : $CROP"
fi

mkdir -p "$OUT"
for s in "${SIZES[@]}"; do
  convert "$SRC" -crop "$CROP" +repage -filter Lanczos -resize "${s}x${s}" -strip "$OUT/icon-${s}.png"
done

echo "✓ Icones ecrites dans ui/icons/ : ${SIZES[*]}"
echo "  → verifie le rendu (ui/icons/icon-256.png), puis : npm run build:ext"
