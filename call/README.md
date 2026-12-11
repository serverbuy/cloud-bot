# hyka Call-Bot

Telefonieren über **sipup** direkt in einem Discord-Voice-Channel.

- `/call +4915112345678`: Der Bot kommt in deinen Voice-Channel und ruft die Nummer an. Alle im Channel hören und sprechen mit.
- `/auflegen`: beendet den Anruf.
- **Eingehende Anrufe** auf deine sipup-Nummer erscheinen im Call-Kanal mit den Buttons **Annehmen** und **Ablehnen**. Wer annimmt, bekommt den Anruf in seinen Voice-Channel.
- Nur Leute mit der **Call-Rolle** dürfen anrufen und annehmen. Es läuft immer nur ein Anruf gleichzeitig, nach `MAX_CALL_MINUTES` wird automatisch aufgelegt.

```
Discord-Voice ⇄ Bot (Node.js) ⇄ Asterisk ⇄ sipup ⇄ Telefonnetz
```

Läuft **nicht auf Render**, weil Telefonie offene UDP-Ports braucht. Getestet wird auf dem eigenen PC, dauerhaft läuft es auf einem kleinen Linux-Server (z. B. Oracle Cloud Free).

## 1. Eigenen Discord-Bot anlegen

1. https://discord.com/developers/applications → **New Application** → z. B. „hyka Call“.
2. **Bot** → **Reset Token** → den Token kopieren.
3. **OAuth2 → URL Generator**: Scopes `bot` + `applications.commands`, Berechtigungen *View Channels, Send Messages, Connect, Speak, Use Voice Activity*. Mit dem Link den Bot auf hyka einladen.
4. In Discord eine Rolle „Call“ anlegen und einen Textkanal „📞-calls“ erstellen. Mit Rechtsklick → **ID kopieren** holst du dir die IDs (dafür muss der Entwicklermodus an sein).

## 2. Konfigurieren

```
cd call
copy .env.example .env      (Linux/Mac: cp .env.example .env)
```
Füll `.env` aus. `SIP_SRTP` muss zur Einstellung **Verschlüsselung** beim Gerät in sipup passen (An = 1, Aus = 0).

> Der Bot nutzt dasselbe sipup-Gerät wie MicroSIP. Sind beide gleichzeitig angemeldet, klingelt ein eingehender Anruf eventuell nur bei einem von beiden. Schließ MicroSIP, wenn der Bot läuft.

## 3. Starten

Du brauchst **Docker Desktop** (Windows) bzw. Docker (Linux).

```
docker compose up -d --build
docker compose logs -f
```

Wenn alles klappt, steht in den Logs `Eingeloggt als …` und `Mit Asterisk verbunden`. Ob die Anmeldung bei sipup geklappt hat, prüfst du so:

```
docker compose exec asterisk asterisk -rx "pjsip show registrations"
```
`Registered` = alles gut. `Rejected` = Benutzername oder Passwort falsch. Bleibt es bei `Unregistered`, probier `SIP_TLS=0`.

Stoppen: `docker compose down`

## Auf einem Server (24/7)

Gleiche Schritte auf dem Linux-Server. Zusätzlich:
- In `.env` `PUBLIC_IP=` auf die öffentliche IP des Servers setzen.
- In der Firewall bzw. Security List des Servers **UDP 10000–10100** freigeben.
