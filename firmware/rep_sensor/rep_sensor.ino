/*
  Sensor de repetições para máquina de academia — protótipo
  Placa: ESP32 (qualquer DevKit)  |  Sensor: MPU-6050 (I2C)

  Ligações:
    MPU-6050 VCC -> 3V3
    MPU-6050 GND -> GND
    MPU-6050 SDA -> GPIO 21
    MPU-6050 SCL -> GPIO 22
    (AD0 solto ou no GND = endereço 0x68)

  O que faz:
    - Lê o acelerômetro e o giroscópio a 100 Hz.
    - Faz a média de 2 leituras e envia 50 amostras/s por Bluetooth (BLE).
    - A página no celular/tablet filtra o sinal, desenha o gráfico e conta as
      repetições (assim dá para ajustar a sensibilidade sem regravar a placa).

  Pacote BLE (16 bytes, little-endian), uma notificação por amostra:
    uint32 t_ms | int16 ax ay az | int16 gx gy gz
    Acelerômetro em ±4 g  (8192 contagens = 1 g)
    Giroscópio   em ±500 °/s (65.5 contagens = 1 °/s)

  Bibliotecas: só as que já vêm com o pacote "esp32" da Espressif
  (Wire e BLE). Testado com o core Arduino-ESP32 2.x e 3.x.
*/

#include <Wire.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

// ---------- Configuração ----------
#define DEVICE_NAME   "RepSensor"
#define SERVICE_UUID  "8f1d0001-5c3a-4d7e-9b1a-2a6f3c9e7b10"
#define DATA_UUID     "8f1d0002-5c3a-4d7e-9b1a-2a6f3c9e7b10"

const uint8_t  MPU_ADDR      = 0x68;
const int      PIN_SDA       = 21;
const int      PIN_SCL       = 22;
const int      PIN_LED       = 2;     // LED azul da maioria dos DevKits
const uint32_t SAMPLE_US     = 10000; // 100 Hz
const uint8_t  AVG_SAMPLES   = 2;     // 100 Hz / 2 = 50 envios por segundo

// ---------- Estado ----------
BLECharacteristic *dataChar = nullptr;
volatile bool deviceConnected = false;
bool wasConnected = false;

int32_t acc[6] = {0};
uint8_t accCount = 0;
uint32_t nextSampleUs = 0;

// ---------- MPU-6050 ----------
void mpuWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(val);
  Wire.endTransmission();
}

uint8_t mpuRead8(uint8_t reg) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.endTransmission(false);
  Wire.requestFrom(MPU_ADDR, (uint8_t)1);
  return Wire.available() ? Wire.read() : 0xFF;
}

bool mpuInit() {
  mpuWrite(0x6B, 0x01); // PWR_MGMT_1: acorda, clock do giroscópio X
  delay(50);
  mpuWrite(0x19, 0x09); // SMPLRT_DIV: 1 kHz / (1+9) = 100 Hz
  mpuWrite(0x1A, 0x03); // CONFIG: filtro passa-baixa ~44 Hz
  mpuWrite(0x1B, 0x08); // GYRO_CONFIG: ±500 °/s
  mpuWrite(0x1C, 0x08); // ACCEL_CONFIG: ±4 g
  uint8_t who = mpuRead8(0x75);
  Serial.printf("MPU WHO_AM_I = 0x%02X\n", who);
  // 0x68 é o original; alguns clones respondem 0x70, 0x72 ou 0x98 e funcionam igual.
  return who != 0xFF && who != 0x00;
}

bool mpuReadAll(int16_t out[6]) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(MPU_ADDR, (uint8_t)14) != 14) return false;
  uint8_t b[14];
  for (int i = 0; i < 14; i++) b[i] = Wire.read();
  out[0] = (int16_t)(b[0] << 8 | b[1]);   // ax
  out[1] = (int16_t)(b[2] << 8 | b[3]);   // ay
  out[2] = (int16_t)(b[4] << 8 | b[5]);   // az
  // b[6], b[7] = temperatura (ignorada)
  out[3] = (int16_t)(b[8] << 8 | b[9]);   // gx
  out[4] = (int16_t)(b[10] << 8 | b[11]); // gy
  out[5] = (int16_t)(b[12] << 8 | b[13]); // gz
  return true;
}

// ---------- BLE ----------
class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *s) override { deviceConnected = true; }
  void onDisconnect(BLEServer *s) override { deviceConnected = false; }
};

void bleInit() {
  BLEDevice::init(DEVICE_NAME);
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());
  BLEService *service = server->createService(SERVICE_UUID);
  dataChar = service->createCharacteristic(
      DATA_UUID, BLECharacteristic::PROPERTY_NOTIFY | BLECharacteristic::PROPERTY_READ);
  dataChar->addDescriptor(new BLE2902());
  service->start();
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(SERVICE_UUID);
  adv->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.println("BLE anunciando como \"" DEVICE_NAME "\"");
}

void sendSample(uint32_t t, const int16_t v[6]) {
  uint8_t p[16];
  p[0] = t & 0xFF; p[1] = (t >> 8) & 0xFF; p[2] = (t >> 16) & 0xFF; p[3] = (t >> 24) & 0xFF;
  for (int i = 0; i < 6; i++) {
    p[4 + 2 * i] = v[i] & 0xFF;
    p[5 + 2 * i] = (v[i] >> 8) & 0xFF;
  }
  dataChar->setValue(p, sizeof(p));
  dataChar->notify();
}

// ---------- Programa ----------
void setup() {
  Serial.begin(115200);
  pinMode(PIN_LED, OUTPUT);
  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(400000);

  while (!mpuInit()) {
    Serial.println("MPU-6050 não encontrado. Confira os fios SDA/SCL/3V3/GND.");
    digitalWrite(PIN_LED, !digitalRead(PIN_LED));
    delay(500);
  }
  bleInit();
  nextSampleUs = micros();
}

void loop() {
  // Reinicia o anúncio quando o celular desconecta
  if (!deviceConnected && wasConnected) {
    delay(200);
    BLEDevice::startAdvertising();
    Serial.println("Desconectado; anunciando de novo");
  }
  wasConnected = deviceConnected;

  // LED: aceso = conectado, piscando devagar = esperando conexão
  digitalWrite(PIN_LED, deviceConnected ? HIGH : ((millis() / 500) % 2));

  if ((int32_t)(micros() - nextSampleUs) < 0) return;
  nextSampleUs += SAMPLE_US;

  int16_t v[6];
  if (!mpuReadAll(v)) return;
  for (int i = 0; i < 6; i++) acc[i] += v[i];
  if (++accCount < AVG_SAMPLES) return;

  int16_t avg[6];
  for (int i = 0; i < 6; i++) { avg[i] = acc[i] / AVG_SAMPLES; acc[i] = 0; }
  accCount = 0;

  if (deviceConnected) sendSample(millis(), avg);

  // Descomente para ver os dados no Serial Plotter da IDE Arduino:
  // Serial.printf("%d,%d,%d\n", avg[0], avg[1], avg[2]);
}
