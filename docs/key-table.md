# Key table

RC5 address **0x01**, carrier **36 kHz**. WiFi code = Vestel Smart Center key code (1000 + RC5 command).

| Key | RC5 cmd | WiFi code | Flipper name | LIRC |
|---|---|---|---|---|
| Power | 0x0C | 1012 | Power | KEY_POWER |
| Mute | 0x0D | 1013 | Mute | KEY_MUTE |
| Source | 0x38 | 1056 | Input | KEY_VIDEO |
| TV | 0x26 | 1038 | TV | KEY_TV |
| Volume + | 0x10 | 1016 | Vol_up | KEY_VOLUMEUP |
| Volume - | 0x11 | 1017 | Vol_dn | KEY_VOLUMEDOWN |
| Programme + | 0x20 | 1032 | Ch_next | KEY_CHANNELUP |
| Programme - | 0x21 | 1033 | Ch_prev | KEY_CHANNELDOWN |
| Up | 0x14 | 1020 | Up | KEY_UP |
| Down | 0x13 | 1019 | Down | KEY_DOWN |
| Left | 0x15 | 1021 | Left | KEY_LEFT |
| Right | 0x16 | 1022 | Right | KEY_RIGHT |
| OK | 0x35 | 1053 | Ok | KEY_OK |
| Back | 0x0A | 1010 | Back | KEY_BACK |
| Exit | 0x25 | 1037 | Exit | KEY_EXIT |
| Info | 0x12 | 1018 | Info | KEY_INFO |
| Quick Menu | 0x2B | 1043 | Quick_Menu | KEY_MENU |
| Guide | 0x2F | 1047 | Guide | KEY_EPG |
| Red | 0x37 | 1055 | Red | KEY_RED |
| Green | 0x36 | 1054 | Green | KEY_GREEN |
| Yellow | 0x32 | 1050 | Yellow | KEY_YELLOW |
| Blue | 0x34 | 1052 | Blue | KEY_BLUE |
| Play | 0x19 | 1025 | Play | KEY_PLAY |
| Pause | 0x31 | 1049 | Pause | KEY_PAUSE |
| Stop | 0x18 | 1024 | Stop | KEY_STOP |
| Rewind | 0x1B | 1027 | Fast_ba | KEY_REWIND |
| Fast Forward | 0x1C | 1028 | Fast_fo | KEY_FASTFORWARD |
| Record | 0x33 | 1051 | Record | KEY_RECORD |
| 1 | 0x01 | 1001 | 1 | KEY_1 |
| 2 | 0x02 | 1002 | 2 | KEY_2 |
| 3 | 0x03 | 1003 | 3 | KEY_3 |
| 4 | 0x04 | 1004 | 4 | KEY_4 |
| 5 | 0x05 | 1005 | 5 | KEY_5 |
| 6 | 0x06 | 1006 | 6 | KEY_6 |
| 7 | 0x07 | 1007 | 7 | KEY_7 |
| 8 | 0x08 | 1008 | 8 | KEY_8 |
| 9 | 0x09 | 1009 | 9 | KEY_9 |
| 0 | 0x00 | 1000 | 0 | KEY_0 |
| Netflix | 0x27 | 1039 (alt 1064) | Netflix | KEY_NETFLIX |
| YouTube | 0x3B | 1059 (alt 1062) | Youtube | KEY_PROG1 |
| Freeview Play | 0x1A | 1026 | Freeview_Play | KEY_PROG2 |
| Internet | 0x2E | 1046 | Browser | KEY_WWW |
| Media Browser | 0x39 | 1057 | Media | KEY_MEDIA |
| Text | 0x3C | 1060 (alt 1255) | Text | KEY_TEXT |
| Subtitles | 0x1F | 1031 | Subtitle | KEY_SUBTITLE |
| Language | 0x0F | 1015 | Language | KEY_LANGUAGE |
| Aspect Ratio | 0x0B | 1011 | Aspect_Ratio | KEY_ZOOM |

**Extra keys** (not in the 47-key universal map, confirmed from other Vestel RC5 captures / Smart Center tables):

| Key | RC5 cmd | WiFi code | Flipper name | LIRC |
|---|---|---|---|---|
| Home / Menu | 0x30 | 1048 | Menu | KEY_HOME |
| Last Channel | 0x22 | 1034 | Prev_ch | KEY_PREVIOUS |
| Audio | 0x23 | 1035 | Audio | KEY_AUDIO |
| Favourites | 0x28 | 1040 | Favourites | KEY_FAVORITES |
| Sleep Timer | 0x2A | 1042 | Sleep | KEY_SLEEP |
| Channel List | 0x2D | 1045 | Channel_List | KEY_CHANNEL |
