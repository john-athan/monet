#!/usr/bin/env bash
# Monet's server-side preparation, run as root by the template's install.sh before the build is swapped in.
set -euo pipefail
# libvips makes thumbnails and reads HEIC and PDF, ffmpeg handles video, unzip and rsync are for GeoNames and the models,
# poppler-utils gives the text of documents.
need=""; for p in libvips-tools ffmpeg unzip rsync poppler-utils; do dpkg -s $p >/dev/null 2>&1 || need="$need $p"; done
# The system libraries the unpacked LibreOffice below loads and does not bring along (NEEDED of its headless parts,
# read from the 26.8.3 packages): each is installed only where no library of that name is there.
for l in libX11.so.6:libx11-6 libX11-xcb.so.1:libx11-xcb1 libXext.so.6:libxext6 libXinerama.so.1:libxinerama1 \
  libcairo.so.2:libcairo2 libcups.so.2:libcups2t64 libdbus-1.so.3:libdbus-1-3 libfontconfig.so.1:libfontconfig1 \
  libfreetype.so.6:libfreetype6 libglib-2.0.so.0:libglib2.0-0t64 libnss3.so:libnss3 libnspr4.so:libnspr4 \
  libavahi-client.so.3:libavahi-client3 libgssapi_krb5.so.2:libgssapi-krb5-2; do
  ldconfig -p | grep -qF "${l%:*} (" || need="$need ${l#*:}"
done
[ -z "$need" ] || apt-get install -y -qq --no-install-recommends $need >/dev/null
# Monet's own LibreOffice (docs/files.md), the only one it asks for: it turns documents and slides into PDF, and the
# distribution's 24.2 reads no current Pages, Keynote or Numbers file as well. The official packages are unpacked, not
# installed, so a desktop LibreOffice on this machine stays as it is. MONET_SOFFICE in the unit.
LO_VER=26.8.3 LO_SHA=e7cd3538e85818ff9dd9bb65386769fde927011242aace5a144989f4000dcabf LO_DIR=/opt/monet-libreoffice
if [ "$(cat $LO_DIR/.version 2>/dev/null)" != "$LO_VER" ]; then
  t=$(mktemp -d)
  curl -fsSL -o "$t/lo.tgz" "https://download.documentfoundation.org/libreoffice/stable/$LO_VER/deb/x86_64/LibreOffice_${LO_VER}_Linux_x86-64_deb.tar.gz"
  echo "$LO_SHA  $t/lo.tgz" | sha256sum -c --quiet
  tar xzf "$t/lo.tgz" -C "$t" && mkdir "$t/root"
  for d in "$t"/*/DEBS/*.deb; do case "$d" in *desktop-integration*) ;; *) dpkg-deb -x "$d" "$t/root" ;; esac; done
  rm -rf "$LO_DIR" && mv "$t"/root/opt/libreoffice* "$LO_DIR" && echo "$LO_VER" > "$LO_DIR/.version" && rm -rf "$t"
fi
id monet >/dev/null 2>&1 || useradd --system --home-dir /var/lib/monet --shell /usr/sbin/nologin monet
install -d -o monet -g monet -m 700 /var/lib/monet /var/lib/monet/models /var/lib/monet/geonames
# GeoNames once: cities of 15000 people and up, plus the state names
if [ ! -s /var/lib/monet/geonames/cities15000.txt ]; then
  cd /var/lib/monet/geonames
  curl -fsSL -O https://download.geonames.org/export/dump/cities15000.zip
  curl -fsSL -O https://download.geonames.org/export/dump/admin1CodesASCII.txt
  unzip -oq cities15000.zip && rm -f cities15000.zip
  chown -R monet:monet /var/lib/monet/geonames
fi
