#include <WiFi.h>
#include <WebSocketsServer.h>
#include <SPI.h>

// --- Wi-Fi Access Point Credentials ---
const char* ssid = "ESP32_Sensor";
const char* password = "password123";

// Create a WebSocket server on port 81
WebSocketsServer webSocket = WebSocketsServer(81);

// --- Custom PCB Pin Definitions ---
const int CS_PIN = 11;
const int MISO_PIN = 12;
const int SCLK_PIN = 13;
const int MOSI_PIN = 10; 

// --- High-Speed Timing and Buffering ---
// Target: 40,000 Hz -> 1 sample exactly every 25 microseconds
const unsigned long SAMPLE_INTERVAL_US = 25; 
const int BUFFER_SIZE = 2000; // 50ms of data per packet (20 Hz Network Send Rate)

uint16_t bufferA[BUFFER_SIZE];
uint16_t bufferB[BUFFER_SIZE];
volatile bool useBufferA = true;
volatile bool bufferReady = false;
volatile uint16_t* readyBuffer = nullptr;
int bufferIndex = 0;
unsigned long lastSampleTime = 0;

TaskHandle_t NetworkTask;

// --- Core 0: Wi-Fi Transmission Task ---
void networkTask(void * parameter) {
  for(;;) {
    // Process WebSocket client connections
    webSocket.loop(); 

    // If a buffer is completely full from Core 1
    if (bufferReady && readyBuffer != nullptr) {
      uint16_t* sendBuffer = (uint16_t*)readyBuffer;
      
      // Reset flag immediately so Core 1 can trigger it again later
      bufferReady = false; 
      
      // Blast the 50ms buffer to all connected clients
      webSocket.broadcastBIN((uint8_t*)sendBuffer, BUFFER_SIZE * sizeof(uint16_t));
    }
    
    // Crucial: Yield 1 millisecond so the ESP32 Wi-Fi stack doesn't crash
    vTaskDelay(1);
  }
}

void setup() {
  Serial.begin(115200);

  // Setup SPI
  pinMode(CS_PIN, OUTPUT);
  digitalWrite(CS_PIN, HIGH);
  SPI.begin(SCLK_PIN, MISO_PIN, MOSI_PIN, -1);
  
  // Keep SPI transaction active permanently (Lowered to 2MHz for stable ADC reads)
  SPI.beginTransaction(SPISettings(2000000, MSBFIRST, SPI_MODE0));

  // Start Access Point (AP Mode)
  Serial.println("\nStarting Wi-Fi Access Point...");
  WiFi.softAP(ssid, password);
  // Reduce Wi-Fi TX power to 8.5 dBm to eliminate heavy RF current surges on the 3.3V rail
  WiFi.setTxPower(WIFI_POWER_8_5dBm);
  IPAddress IP = WiFi.softAPIP();
  Serial.print("Connect your PC to Wi-Fi SSID: ");
  Serial.println(ssid);
  Serial.print("ESP32 IP Address: ");
  Serial.println(IP);

  // Start WebSocket Server
  webSocket.begin();
  Serial.println("WebSocket Server started on Port 81");

  // Pin the Heavy Network Operations to Core 0 (PRO_CPU)
  xTaskCreatePinnedToCore(
    networkTask,
    "NetworkTask",
    10000,
    NULL,
    1,
    &NetworkTask,
    0 // Pinned to Core 0
  );

  // Core 1 (APP_CPU) is now 100% free. 
  // We will use the native Arduino loop() below for absolute zero-overhead tight polling.
  lastSampleTime = micros();
}

// --- Core 1: Tight Polling Acquisition ---
// The Arduino loop() runs natively on Core 1. Because Network is on Core 0, 
// this loop has zero OS interruptions.
void loop() {
  unsigned long currentMicros = micros();
  
  if (currentMicros - lastSampleTime >= SAMPLE_INTERVAL_US) {
    lastSampleTime += SAMPLE_INTERVAL_US; // Maintain strict phase lock
    
    digitalWrite(CS_PIN, LOW);
    uint16_t rawData = SPI.transfer16(0x0000);
    digitalWrite(CS_PIN, HIGH);

    uint16_t adcValue = rawData & 0x0FFF;

    if (useBufferA) {
      bufferA[bufferIndex] = adcValue;
    } else {
      bufferB[bufferIndex] = adcValue;
    }
    
    bufferIndex++;

    if (bufferIndex >= BUFFER_SIZE) {
      bufferIndex = 0; 
      readyBuffer = useBufferA ? bufferA : bufferB;
      useBufferA = !useBufferA;
      bufferReady = true; 
    }
  }
  
  // yield() safely feeds the Core 1 Watchdog Timer in just 1-2 microseconds
  yield(); 
}
