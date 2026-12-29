#!/bin/bash
# Installs the kit in a Debian/Ubuntu container. Run as root from any directory.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tesseract-ocr tesseract-ocr-spa tesseract-ocr-cat ghostscript qpdf ffmpeg >/dev/null
command -v uv >/dev/null || pip install -q uv
[ -x /opt/jlosic-tools/bin/python ] || uv venv -q /opt/jlosic-tools
uv pip install -q --python /opt/jlosic-tools/bin/python ocrmypdf==17.16.0 pyhanko==0.38.2 pymupdf==2.3 \
  faster-whisper==1.2.1 piper-tts==1.9.3 'markitdown[docx,xlsx,pptx,outlook]==0.1.10'
install -m 644 "$here/kit.py" /opt/jlosic-tools/kit.py
install -m 644 "$here/web.cjs" /opt/jlosic-tools/web.cjs
printf '#!/bin/sh\nexec /opt/jlosic-tools/bin/python -I /opt/jlosic-tools/kit.py "$@"\n' > /usr/local/bin/kit
chmod 755 /usr/local/bin/kit
mkdir -p "$HOME/.claude/skills/jlosic-kit"
install -m 644 "$here/SKILL.md" "$HOME/.claude/skills/jlosic-kit/SKILL.md"
install -m 644 "$here/PLAZOS.md" "$HOME/.claude/skills/jlosic-kit/PLAZOS.md"
kit continuidad instalar
kit indexar /tmp/kit-check.db "$here" && rm -f /tmp/kit-check.db
