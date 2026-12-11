#!/bin/sh
# Builds the Asterisk config from environment variables, then starts Asterisk.
set -eu

: "${SIP_USER:?SIP_USER fehlt}"
: "${SIP_PASSWORD:?SIP_PASSWORD fehlt}"
: "${ARI_PASSWORD:?ARI_PASSWORD fehlt}"
SIP_SERVER="${SIP_SERVER:-sip.sipup.org}"
SIP_TLS="${SIP_TLS:-1}"
SIP_SRTP="${SIP_SRTP:-1}"

if [ "$SIP_TLS" = "1" ]; then
  TRANSPORT="transport-tls"
  SERVER_URI="sip:${SIP_SERVER}:5061;transport=tls"
  # Asterisk needs a certificate for its TLS transport, even as a client.
  mkdir -p /etc/asterisk/keys
  if [ ! -f /etc/asterisk/keys/asterisk.pem ]; then
    openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=callbot" \
      -keyout /etc/asterisk/keys/asterisk.key -out /etc/asterisk/keys/asterisk.pem >/dev/null 2>&1
  fi
else
  TRANSPORT="transport-udp"
  SERVER_URI="sip:${SIP_SERVER}:5060"
fi

if [ "$SIP_SRTP" = "1" ]; then MEDIA_ENCRYPTION="sdes"; else MEDIA_ENCRYPTION="no"; fi

if [ -n "${PUBLIC_IP:-}" ]; then
  EXTERNAL="external_media_address=${PUBLIC_IP}
external_signaling_address=${PUBLIC_IP}
local_net=172.16.0.0/12
local_net=10.0.0.0/8
local_net=192.168.0.0/16"
else
  EXTERNAL=""
fi

export SIP_USER SIP_PASSWORD SIP_SERVER ARI_PASSWORD TRANSPORT SERVER_URI MEDIA_ENCRYPTION EXTERNAL

for f in /etc/asterisk-templates/*.conf; do
  envsubst '$SIP_USER $SIP_PASSWORD $SIP_SERVER $ARI_PASSWORD $TRANSPORT $SERVER_URI $MEDIA_ENCRYPTION $EXTERNAL' \
    < "$f" > "/etc/asterisk/$(basename "$f")"
done

exec asterisk -f -vvv
