#!/usr/bin/env python3
"""Serveur HTTPS local pour tester la bannière `caution` en conditions réelles.

Le moteur ne juge que l'URL : on sert une page locale inoffensive derrière un
domaine dont la FORME EXACTE donne `caution` (vérifiée au moteur réel via
`npm run ui:warning-preview -- "https://secure-amazon-update.com:4443/"`,
score 0.56 : combosquat seul, CNN muet — le schéma ET le port comptent, le CNN
lit l'URL caractère par caractère ; en http:// il corrobore tout en `block`).

LE PIÈGE FIREFOX (mesuré) : sur Firefox le moteur cert local est gated mais
actif dès que la suspicion passe 0.35. Un cert auto-signé (même avec exception
acceptée) → « chaîne non fiable » 0.56, et un cert de confiance ÉMIS À L'INSTANT
→ `cert.newborn` 0.42 : dans les deux cas la corroboration pousse le verdict en
`block`. Pour obtenir l'orange, le cert doit être DE CONFIANCE **et** ANTIDATÉ
(≥ 30 jours → le moteur cert n'émet aucun signal, verdict inchangé à 0.56).
D'où la CA locale de test ci-dessous (nécessite le module python `cryptography` ;
sinon repli openssl auto-signé → rouge cert attendu sur Firefox).

La CA générée est bridée par une *name constraint* : elle ne peut signer QUE
secure-amazon-update.com — l'importer dans le navigateur ne présente pas de
risque au-delà de ce domaine de test. La supprimer après, quand même.

Usage :
  1. Une fois :  echo "127.0.0.1 secure-amazon-update.com" | sudo tee -a /etc/hosts
  2.             npm run serve:caution        (ou python3 tools/serve-caution.py)
  3. Importer la CA affichée (~/phishguard-caution/ca.pem — dans le HOME, car le
     sélecteur de fichiers d'un Firefox Snap/Flatpak ne voit pas /tmp) :
     - Firefox : Paramètres → Vie privée et sécurité → Certificats → Afficher
       les certificats → Autorités → Importer → cocher « identifier des sites web »
     - Chrome  : facultatif (sans import : avertissement TLS → Avancé → Continuer)
  4. Visiter     https://secure-amazon-update.com:4443/
  5. Nettoyage : retirer la CA du navigateur, puis
       sudo sed -i '/secure-amazon-update.com/d' /etc/hosts
       rm -rf ~/phishguard-caution

Résultat attendu (CA importée, cert antidaté) : bannière ORANGE + badge « ! »
sur les DEUX navigateurs — le moteur cert Firefox voit un cert sain et âgé et
se tait. Variante instructive déjà validée : cert auto-signé + exception →
interstitiel ROUGE « certificat incohérent » sur Firefox (combosquat 0.56 +
cert non fiable 0.56 → noisy-OR ≈ 0.81), preuve du câblage getSecurityInfo.
"""
import http.server
import os
import socket
import ssl
import subprocess
import sys

DOMAIN = "secure-amazon-update.com"
PORT = 4443
# Dans le HOME (pas /tmp) : le sélecteur de fichiers d'un navigateur sandboxé
# (Snap/Flatpak) ne voit que le home — nécessaire pour importer ca.pem.
WORKDIR = os.path.expanduser("~/phishguard-caution")
CA_PEM = os.path.join(WORKDIR, "ca.pem")
CERT_PEM = os.path.join(WORKDIR, "cert.pem")  # feuille + CA (chaîne servie)
KEY_PEM = os.path.join(WORKDIR, "key.pem")
BACKDATE_DAYS = 60  # ≥ 30 → aucun signal d'âge du moteur cert

INDEX_HTML = """<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Test PhishGuard</title></head>
<body style="font: 18px/1.6 system-ui; max-width: 40em; margin: 4em auto;">
  <h1>Page de test locale PhishGuard</h1>
  <p>Ce site est servi par <code>tools/serve-caution.py</code> sur votre machine.
     Seule son <strong>URL</strong> est suspecte — la bannière orange doit
     apparaître en haut de cette page (verdict <code>caution</code>).</p>
  <p>À tester : la croix ✕ (ne doit pas revenir pour ce domaine dans la session),
     « Approuver ce site » (allowlist → badge vert au rechargement), le popup.</p>
</body></html>
"""


def gen_trusted_backdated() -> bool:
    """CA locale (name-constrained au domaine) + feuille antidatée. True si OK."""
    try:
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
    except ImportError:
        return False
    import datetime

    # naïf-UTC : ce que cryptography 41 attend, sans DeprecationWarning d'utcnow()
    now = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    day = datetime.timedelta(days=1)

    def new_key():
        return rsa.generate_private_key(public_exponent=65537, key_size=2048)

    ca_key, leaf_key = new_key(), new_key()
    ca_name = x509.Name(
        [x509.NameAttribute(NameOID.COMMON_NAME, f"PhishGuard CA de test ({DOMAIN} uniquement)")]
    )

    ca = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - (BACKDATE_DAYS + 1) * day)
        .not_valid_after(now + 90 * day)
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        # La CA ne peut signer QUE ce domaine : l'import est sans risque au-delà.
        .add_extension(
            x509.NameConstraints(permitted_subtrees=[x509.DNSName(DOMAIN)], excluded_subtrees=None),
            critical=True,
        )
        .add_extension(
            x509.KeyUsage(
                key_cert_sign=True, crl_sign=True, digital_signature=False,
                content_commitment=False, key_encipherment=False, data_encipherment=False,
                key_agreement=False, encipher_only=False, decipher_only=False,
            ),
            critical=True,
        )
        .sign(ca_key, hashes.SHA256())
    )

    leaf = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, DOMAIN)]))
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - BACKDATE_DAYS * day)  # l'ANTIDATAGE qui fait taire cert.newborn
        .not_valid_after(now + 30 * day)
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(DOMAIN)]), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .sign(ca_key, hashes.SHA256())
    )

    pem = serialization.Encoding.PEM
    with open(CA_PEM, "wb") as f:
        f.write(ca.public_bytes(pem))
    with open(CERT_PEM, "wb") as f:  # chaîne complète : feuille puis CA
        f.write(leaf.public_bytes(pem) + ca.public_bytes(pem))
    with open(KEY_PEM, "wb") as f:
        f.write(
            leaf_key.private_bytes(
                pem, serialization.PrivateFormat.TraditionalOpenSSL, serialization.NoEncryption()
            )
        )
    os.chmod(KEY_PEM, 0o600)
    print(f"✓ CA de test + cert antidaté de {BACKDATE_DAYS} j générés dans {WORKDIR}")
    print(f"  → importer {CA_PEM} dans le navigateur (voir l'en-tête du script)")
    return True


def gen_selfsigned_fallback() -> None:
    """Repli sans `cryptography` : auto-signé, daté d'aujourd'hui.
    Firefox : rouge cert attendu (non fiable + newborn) ; Chrome : orange."""
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
         "-keyout", KEY_PEM, "-out", CERT_PEM, "-days", "30", "-subj", f"/CN={DOMAIN}",
         "-addext", f"subjectAltName=DNS:{DOMAIN}"],
        check=True, capture_output=True,
    )
    print("⚠ module python `cryptography` absent → cert auto-signé daté d'aujourd'hui.")
    print("  Sur Firefox le moteur cert corroborera → interstitiel ROUGE (attendu).")
    print("  Pour l'orange sur Firefox : pip install cryptography, supprimer")
    print(f"  {WORKDIR} et relancer.")


def ensure_cert() -> None:
    # ca.pem absent = jamais généré, ou reliquat de l'ancien montage auto-signé
    # (qui donnait rouge sur Firefox) : on regénère tout.
    if os.path.exists(CA_PEM) and os.path.exists(CERT_PEM) and os.path.exists(KEY_PEM):
        print(f"✓ certificats existants réutilisés ({WORKDIR})")
        return
    if not gen_trusted_backdated():
        gen_selfsigned_fallback()


def check_hosts() -> None:
    try:
        ip = socket.gethostbyname(DOMAIN)
    except socket.gaierror:
        ip = None
    if ip != "127.0.0.1":
        print(f"⚠ {DOMAIN} ne pointe pas vers 127.0.0.1 (actuellement : {ip or 'ne résout pas'}).")
        print("  À faire UNE fois avant de visiter l'URL :")
        print(f'    echo "127.0.0.1 {DOMAIN}" | sudo tee -a /etc/hosts')
        print("  (le serveur démarre quand même — la ligne peut être ajoutée après)\n")


def main() -> None:
    os.makedirs(WORKDIR, exist_ok=True)
    with open(os.path.join(WORKDIR, "index.html"), "w") as f:
        f.write(INDEX_HTML)
    ensure_cert()
    check_hosts()

    os.chdir(WORKDIR)  # SimpleHTTPRequestHandler sert le dossier courant
    try:
        srv = http.server.HTTPServer(("127.0.0.1", PORT), http.server.SimpleHTTPRequestHandler)
    except OSError as e:
        sys.exit(f"✗ impossible d'écouter sur 127.0.0.1:{PORT} ({e}) — serveur déjà lancé ?")
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(CERT_PEM, KEY_PEM)
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)

    print(f"→ https://{DOMAIN}:{PORT}/   (Ctrl-C pour arrêter)")
    print(f"  nettoyage après : retirer la CA du navigateur, sudo sed -i '/{DOMAIN}/d' /etc/hosts")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\narrêté.")


if __name__ == "__main__":
    main()
