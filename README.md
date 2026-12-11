# RepSensor — contador de repetições para máquina de academia (protótipo)

Sensor ESP32 + MPU-6050 preso na parte móvel da máquina, enviando dados por Bluetooth
para uma página no celular/tablet que desenha o movimento, conta repetições e séries e
mede o tempo de subida, de descida e de descanso.

```
firmware/rep_sensor/rep_sensor.ino   código do ESP32 (Arduino)
web/index.html                       tela do celular/tablet
web/processor.js                     filtro do sinal + contagem (usado pela tela)
jogo/                                jogo com 3 aparelhos: tela da máquina, personal e sensor
modelo-3d/, caixa-3d/                visualização 3D e caixa para impressão
```

Site: https://salleszx.github.io/repsensor/

## Jogo (demonstração)

Três aparelhos conversam direto pelo navegador:

| Aparelho | Página | O que faz |
|---|---|---|
| Tela presa na máquina | `jogo/` | Mostra um PIN. Depois, o jogo: o aluno guia um bonequinho por um trilho de referência |
| Celular do personal | `jogo/personal.html` | Digita o PIN da tela e define séries, repetições, tempo de subida/descida, descanso e percurso |
| Sensor na pilha de pesos | `jogo/sensor.html` | Por enquanto é um celular; na versão final, o ESP32 + MPU-6050 |

Fluxo: a tela mostra o PIN → o personal conecta e libera o treino → o aluno faz as séries seguindo o trilho
(contagem regressiva, descanso entre séries) → no fim aparecem as estrelas (1 a 3 por série, pela % do tempo
dentro do trilho) por 1 minuto → a tela volta para um PIN novo.

Para a apresentação sem internet ou sem celulares: botão **Demonstração sem celulares** (ou tecla D) na tela da máquina.
Esc volta para o PIN.

Projetos usados como referência:
- [peers/peerjs](https://github.com/peers/peerjs): conexão direta entre os aparelhos (WebRTC), usando o servidor público gratuito do PeerJS só para apresentar um aparelho ao outro.
- [ananthakrishnanbl/localJoy](https://github.com/ananthakrishnanbl/localJoy): padrão "a tela mostra um código e os celulares entram com ele".
- [aruntamura/rep-counter](https://github.com/aruntamura/rep-counter): contagem de repetições com o acelerômetro do celular.

O celular-sensor calcula a altura nele mesmo (`jogo/motion.js`) e manda pronta para a tela, em milímetros, 20 vezes por segundo:
1. Ao ligar, com a pilha parada, aprende a direção e o valor da gravidade e o ruído do próprio sensor.
2. Projeta a aceleração na vertical (usa o giroscópio quando o celular fornece), então a posição do celular na pilha não importa.
3. Integra duas vezes para mover o bonequinho na hora.
4. A cada parada da pilha, a velocidade tem que ser zero e, ao voltar para baixo, a altura também.
   O trecho é refeito descontando o erro, como nos medidores de velocidade de barra (VBT).
   Isso dá o percurso de cada repetição em mm, mostrado no celular-sensor e na tela.

Simulação com ruído, viés e vibração de celular real, 60 leituras/s, celular preso na pilha:
- percurso de cada repetição: erro médio de 4 mm (desvio de 5 mm, máximo de 15 mm);
- altura ao vivo: erro de 1 cm;
- repetições bem lentas (3 a 4 s): o percurso continua com erro de 1 a 2 cm, mas a altura ao vivo pode errar alguns cm;
- com o celular na mão, a medida fica aproximada, a não ser que ele seja apoiado na mesa entre as repetições.

Nenhum desses números foi medido com celular de verdade.
No `jogo/sensor.html`, o botão "Só testar o sensor" mostra a altura e o percurso sem precisar da tela.

Ajustes:
- **Sensibilidade** (no celular-sensor, de 1 a 5, padrão 4). Define o menor movimento que conta como repetição (de 6 cm até 1 cm) e quanta tremida ainda vale como "parado".
  Use 4 com o celular preso na pilha. Use 1–2 com o celular na mão, apoiando na mesa entre as repetições.
- **Percurso medido** (no celular do personal): depois de uma repetição de teste do aluno, o botão "Usar no percurso" ajusta o trilho ao movimento real dele.
- **Tolerância do trilho** (no celular do personal): Fácil, Normal ou Difícil.

## 1. Material
- ESP32 DevKit (qualquer um com Bluetooth LE; o ESP32-C3 e o S3 também servem, mas confira os pinos I2C)
- Módulo MPU-6050 (GY-521)
- 4 fios jumper, cabo USB
- Depois da bancada: caixinha, bateria Li-ion/LiPo 3,7 V, módulo carregador TP4056 com proteção, chave liga-desliga e um ímã de neodímio ou clipe

## 2. Ligações

| MPU-6050 | ESP32   |
|----------|---------|
| VCC      | 3V3     |
| GND      | GND     |
| SDA      | GPIO 21 |
| SCL      | GPIO 22 |

O pino AD0 fica solto (endereço 0x68).

## 3. Gravar o ESP32
1. Instale a Arduino IDE 2.
2. Em *Preferências → URLs adicionais*, cole
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
   e instale o pacote **esp32** (Espressif) no Gerenciador de Placas.
3. Abra `firmware/rep_sensor/rep_sensor.ino`, escolha a placa **ESP32 Dev Module** e a porta, e clique em Carregar.
   Não precisa instalar nenhuma biblioteca extra.
4. Abra o Monitor Serial (115200). Deve aparecer `MPU WHO_AM_I = 0x68` (clones podem mostrar 0x70/0x72/0x98, tudo bem)
   e `BLE anunciando como "RepSensor"`. O LED azul pisca enquanto espera conexão e fica aceso quando conectado.

## 4. Abrir a tela
O Web Bluetooth só funciona em página **https://** (ou `localhost`):

- **Mais fácil:** publique a pasta `web/` no GitHub Pages ou arraste para o Netlify Drop e abra o link no celular.
- **No computador:** dentro de `web/`, rode `python3 -m http.server 8000` e abra `http://localhost:8000` no Chrome.

Navegadores: Chrome no Android, Chrome/Edge no computador. No iPhone/iPad o Safari não tem
Web Bluetooth — use o app gratuito **Bluefy**.

Sem a placa, o botão **Simulação** gera 3 séries de exemplo para você ver tudo funcionando.

## 5. Teste na bancada
1. Conecte, deixe o sensor parado 3 s (ele aprende onde é "para baixo").
2. Levante e abaixe o sensor com a mão, uns 20–30 cm, como se fosse a pilha de pesos.
   Cada subida + descida deve contar 1.
3. Pare por 8 s: a série fecha e o cronômetro de descanso começa.
4. Se contar movimentos pequenos demais, aumente a *sensibilidade*; se deixar de contar, diminua.

## 6. Na máquina
- **Melhor lugar:** em cima da pilha de pesos (ímã na placa superior). Ela só sobe e desce, então o sinal é o mais limpo.
- No cabo ou na pegada também funciona; se a contagem acontecer "ao contrário", marque **Inverter subida/descida**.
- Mantenha o sensor firme: folga gera tremida no gráfico.
- Valide: faça 3 séries contando em voz alta e compare com a tela. Exporte o CSV para guardar os dados.

## Como funciona a contagem (versão 2)
Abordagem inspirada no projeto [aruntamura/rep-counter](https://github.com/aruntamura/rep-counter)
(contador de repetições com o acelerômetro do celular), reescrita para o RepSensor:

1. Usa o **módulo** da aceleração |a|: girar ou inclinar o sensor/celular não cria movimento falso.
2. Põe as leituras numa grade uniforme de 50 Hz (o celular entrega intervalos irregulares).
3. A cada 0,2 s integra os últimos 30 s **por FFT**, só na faixa de 0,2 a 3 Hz → velocidade e altura estimada, sem deriva.
4. Conta 1 repetição por pico de altura que subiu ≥ 30% da amplitude típica (e ≥ o mínimo dos Ajustes), já começou a descer,
   teve aceleração real perto do pico e apareceu em 2 atualizações seguidas.
5. Subida = tempo para ir de baixo até o alto, sem as pausas; descida = trecho de velocidade negativa.

Testes com dados simulados (5 treinos de 3 séries, incluindo o aparelho girando até 0,6 rad e leituras irregulares de celular):
contagem de repetições e séries 100% certa; erro médio de ~0,2 s na subida e ~0,15 s na descida.

## Limites conhecidos
- O deslocamento é estimado: o gráfico mostra a forma do movimento, mas não dá centímetros confiáveis.
- Os últimos ~0,4 s do gráfico ainda se ajustam enquanto chegam dados novos.
- Movimentos muito lentos e uniformes (mais de ~4 s numa fase só) ficam fracos para o acelerômetro.
- Para amplitude e velocidade exatas na versão final: encoder (ou sensor magnético AS5600) na polia.

## Modelo 3D
- `modelo-3d/index.html`: visualização interativa do produto final (máquina + sensor + vista explodida da caixa). Online: https://salleszx.github.io/repsensor/modelo-3d/
- `caixa-3d/caixa_repsensor.scad`: caixa paramétrica no OpenSCAD (grátis). Mude `parte` para `caixa`, `tampa` ou `tudo`.
- `caixa-3d/caixa.stl` e `caixa-3d/tampa.stl`: prontos para fatiar (Cura, PrusaSlicer, Bambu Studio). PETG ou PLA, 0,2 mm, 20%, sem suporte.
  Ferragens: 4 parafusos M3 x 8, 2 ímãs de neodímio 20 x 3 mm (colar com cola epóxi), 2 parafusos M2,5 para o MPU-6050.

## Vídeo de apresentação

O arquivo `video/repsensor-apresentacao.mp4` tem 74 s, em 1280×720.
Mostra o sensor sendo instalado, os componentes um por um, a máquina em uso e o jogo.

A animação é a página `video/index.html` (three.js), que também roda direto no navegador.
O MP4 foi gravado quadro a quadro a partir dela. A trilha de fundo foi sintetizada.

