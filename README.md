# Calculadora de ciclismo

PWA estática para estimar velocidad, potencia, CdA y tiempo de un puerto. Se publica en GitHub Pages desde la raíz de `main`:

https://xabier10.github.io/calculadora-ciclismo/

No hay paso de compilación: HTML, CSS y JavaScript en la raíz. Los cálculos se hacen en el teléfono y no sale ningún dato del dispositivo.

## Qué hace

Cuatro modos, con los mismos parámetros de fondo (masas, altitud, viento, pérdidas, CdA y Crr):

1. **Puerto.** Distancia y desnivel (la pendiente sale de ahí), masa del ciclista y de la bici, y potencia en vatios o en W/kg. Devuelve velocidad, tiempo, VAM, pendiente media y W/kg. El submodo inverso parte de un tiempo (`mm:ss` o `h:mm:ss`) y devuelve los vatios y los W/kg.
2. **v → P.** Velocidad a potencia, con el reparto en rueda: rodadura, gravedad y aerodinámica.
3. **P → v.** Potencia y CdA a velocidad.
4. **CdA.** Potencia y velocidad a CdA.

En **Puerto** hay un tercer submodo, **Por tramos**: varios tramos con su distancia y desnivel a potencia constante. Da el tiempo total, la tabla por tramo y cuánto difiere del tiempo calculado con la pendiente media (en un puerto irregular, la media engaña).

El Crr se elige entre Ordu DK (0,00561), Ordu EUS (0,0057), GP5000 (0,00363), GP5000 TT (0,00252) o un valor manual. Todo se recalcula al escribir y se guarda en `localStorage`. La página no deja hacer zoom (ni pellizco ni doble toque) para que se comporte como una app. **Restablecer** vuelve a los valores de fábrica (sin borrar perfiles ni puertos guardados).

Además:

- **±** junto a viento, pendiente, altitud y desnivel: el teclado numérico del iPhone no tiene signo menos.
- **Comparar con B**: cambia ciclista, bici, CdA, Crr o potencia y muestra la diferencia de tiempo, vatios, velocidad o CdA.
- **Perfiles** (en Parámetros): guardan masas, CdA, cubierta y pérdidas. **Mis puertos**: guardan distancia y desnivel, o los tramos.
- **Compartir enlace**: el cálculo va en la dirección (`#v=1&m=…`), sin perfiles ni puertos guardados.

## Pruebas de CdA

En la pestaña **CdA**, con la potencia y la velocidad medias de una prueba, **Guardar prueba** la anota con su fecha y una nota (posición, casco, ruedas…). Cada prueba guarda también las condiciones de ese día (masas, altitud, pendiente, viento, pérdidas y Crr), así que su CdA no cambia aunque luego se toquen los Parámetros.

La tarjeta **Pruebas de CdA** muestra la media, la mejor, un gráfico con la evolución en orden cronológico (tocando un punto se ven sus datos) y la lista, de la más reciente a la más antigua.

- **Guardar en iCloud** exporta la copia completa (`calculadora-ciclismo.json`), que incluye todas las pruebas.
- **Hoja CSV** crea `pruebas-cda.csv` (punto y coma y coma decimal) para abrir en Numbers o Excel.

## Copia en iCloud y otros dispositivos

**Exportar** genera `calculadora-ciclismo.json` con todo: casillas, tramos, perfiles y puertos guardados. En el iPhone abre la hoja de compartir: elige **Guardar en Archivos → iCloud Drive** y, si ya existe, **Sustituir**. Así en iCloud queda siempre un único archivo, el último. En otro dispositivo (iPhone, iPad o Mac), **Importar** y elige ese archivo.

La app avisa cuando hay cambios sin exportar (punto en el botón y el texto «Hay cambios desde la última copia»). Al importar compara fechas y advierte si en el dispositivo hay cambios más recientes que la copia.

No se sincroniza sola: una web estática sin servidor no puede escribir en iCloud por su cuenta. Safari no deja a las webs acceder a iCloud Drive sin que tú elijas el archivo cada vez.

## Actualizaciones

El service worker pide primero la red (con 3 s de margen) y, sin cobertura, usa la copia guardada. Cada respuesta renueva la copia, así que lo que se publica en `main` llega solo en la siguiente apertura, sin subir ningún número de versión. Si la app llevaba rato abierta en segundo plano, al volver compara los archivos y muestra **Hay una versión nueva · Recargar**.

Si se añade un archivo nuevo (un módulo, un icono), hay que listarlo en `ASSETS` de `sw.js`. Un test lo comprueba.

## Fórmulas

Velocidades en m/s dentro del cálculo (las casillas están en km/h). `m` es la masa total, ciclista más bici. `g = 9,81 m/s²`, como en la hoja. `θ = atan(pendiente)`, con la pendiente en tanto por uno (`% / 100`).

Viento positivo = viento en contra:

```
v_aire = v_suelo + v_en_contra
```

```
F_rodadura = crr · m · g · cos(θ)
F_gravedad = m · g · sin(θ)
F_aero     = ½ · ρ · CdA · v_aire · |v_aire|
P_rueda    = (F_rodadura + F_gravedad + F_aero) · v_suelo
P_ciclista = P_rueda / (1 − η/100)
```

El signo de la fuerza aerodinámica va con `v_aire`: si el viento a favor es más rápido que la bici, el aire empuja y la fuerza sale negativa.

En un puerto:

```
pendiente (%) = desnivel_m / distancia_km / 10
tiempo        = distancia / velocidad
VAM (m/h)     = desnivel_m / tiempo_h
W/kg          = potencia / masa del ciclista
```

De potencia a velocidad no se usa la fórmula cerrada del cúbico de la hoja. Esa expresión desarrolla `(v − v_viento)²` sin valor absoluto y falla con viento a favor fuerte o con el signo de viento que usa esta app. Aquí se resuelve `P_rueda(v) = P_ciclista · (1 − η/100)` por bisección y se toma el cruce de potencia creciente (el equilibrio estable). Con viento nulo y pendiente nula coincide con la raíz del Excel.

### Atmósfera estándar, no el LN de la hoja

La hoja calculaba la temperatura y la presión con `LN(altitud)`:

```
T = 288,15 − LN(h)
p = 101325 · (1 − LN(h) / 288,15) ^ (g · 0,0289644 / 8,31447 / 0,0065)
```

Eso solo se parece a la realidad muy cerca de `h = 1 m` (`LN(1) = 0`). A 1000 m se desvía cientos de kelvin y de hectopascales. Aquí se usa la atmósfera estándar de la troposfera, con la misma `g = 9,81` de la hoja:

```
T   = 288,15 − 0,0065 · h          (K)
p   = 101325 · (1 − 0,0065 · h / 288,15) ^ (g · 0,0289644 / (8,31447 · 0,0065))
ρ   = p · 0,0289644 / (8,31447 · T)
```

Vale entre −500 m y 11 000 m. La celda de densidad del Excel dividía por `8,32558` y la de presión por `8,31447`; aquí las dos usan `8,31447`.

En la hoja, además, `vw` se restaba de la velocidad, así que un valor positivo allí era viento a favor. En la app el positivo es viento en contra, que es lo que se quiere marcar cuando se sale a rodar.

### Comprobación con la fila de Sheet2

Con `h = 1 m` la atmósfera estándar casi coincide con el `LN(1) = 0` de la hoja. Caso de la fila: 13,91 km, 1099 m, 64 kg, bici 10 kg, 280 W, CdA 0,35, Crr 0,003, η 3 %, sin viento.

| | Excel (cacheado) | Este modelo |
| --- | ---: | ---: |
| Velocidad | 15,447 km/h | 15,448 km/h |
| Tiempo | 0:54:02 | 0:54:02 |
| VAM | 1220 m/h | 1220 m/h |

La diferencia de velocidad es unas diezmilésimas de km/h: el redondeo a 2 decimales y el del tiempo al segundo coinciden. Los tests de `node --test` fijan esa comparación y el resto de cálculos (v→P, el cúbico P→v, el CdA y el ciclo inverso).

## Instalar en el iPhone

1. Abre la página en **Safari** (Chrome en iOS no instala la PWA igual).
2. Pulsa el botón de compartir.
3. Elige **Añadir a pantalla de inicio**.
4. Ábrela desde el icono. Tras la primera carga funciona sin cobertura: el service worker guarda HTML, CSS, JavaScript, manifiesto e iconos.

Los datos de la app instalada y los de Safari no se comparten (iOS los guarda por separado). Para pasarlos, Exportar en uno e Importar en el otro.

Hace falta iOS con service workers (Safari 11.3 o posterior; la instalación como app queda más redonda en versiones recientes).

## Tests

```bash
node --test          # física, estado guardado, exportar/importar, enlaces y lista del service worker
npm run test:e2e     # navegador real con Playwright (hace falta tenerlo instalado)
```

Sin dependencias en la app. GitHub Actions ejecuta las dos pruebas en cada push (`.github/workflows/tests.yml`).
