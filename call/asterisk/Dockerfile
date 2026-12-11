FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends asterisk asterisk-modules openssl gettext-base ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY conf/ /etc/asterisk-templates/
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 5060/udp 5061/tcp 8088/tcp 10000-10100/udp
ENTRYPOINT ["/entrypoint.sh"]
