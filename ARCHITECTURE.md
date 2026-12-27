# Giga-Share protocol (1.2.5)

Ports: UDP 52525 (discovery), TCP 52526 (only for versions before 1.2), iroh/QUIC for everything else.

## Discovery
Every 2 s as broadcast, multicast 239.255.52.52 and to known addresses:

    GIGASHARE_V3:{instance_id}|{name}|{device_type}|{tcp_port}|{os_type}|{p2p_id}
    GIGASHARE_X1:{instance_id}|{quic_port}
    GIGASHARE_BYE:{instance_id}

## Transfer
`GSH4` (BLAKE3 per file, checked resume), `GSH3` for 1.0/1.1:
manifest → accept or decline → resume offsets → file bytes → final answer.

## QUIC services (ALPN)

| ALPN | Purpose |
|---|---|
| `giga-share/4`, `/3` | files |
| `giga-share/swarm/1` | one send to many, receivers help each other |
| `giga-share/msg/1` | messages |
| `giga-share/mesh/1` | group messages relayed by members |
| `giga-share/call/1` | call setup and media |
| `giga-share/profile/1` | name, picture, device kind |
| `giga-share/friend/1` | contact request |
| `giga-share/ping/2`, `/1` | presence |

The contact code is the device's Ed25519 public key (`GIGA-` + 64 hex characters).
