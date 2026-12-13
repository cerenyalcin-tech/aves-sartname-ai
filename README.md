# AVES

AVES İHA Takımı için geliştirilmiş, TEKNOFEST 2027 Savaşan İHA Yarışması Şartname Asistanı ve Takım İletişim platformu (PWA).

## 3 Adımda Kurulum ve Telefondan Erişim

### 1. Paketleri Kurun ve API Anahtarını Ayarlayın
Proje klasöründe terminali açın, sanal ortamı oluşturup bağımlılıkları kurun:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

`.env.example` dosyasını `.env` olarak kopyalayıp içine Google AI Studio'dan aldığınız `GEMINI_API_KEY` değerini yazın:

```powershell
Copy-Item .env.example .env
```

Varsayılan şartname PDF'ini (`2026_SAVASAN_İHA_YARISMA_SARTNAMESİ_TR_v1.4_Q373N.pdf`) `data/` klasörüne koyun (veya uygulama açıldıktan sonra arayüzdeki **PDF Değiştir** butonundan yükleyin).

### 2. Sunucuyu Başlatın
Aynı terminalde yerel ağdaki tüm cihazların erişebilmesi için sunucuyu başlatın:

```powershell
uvicorn main:app --host 0.0.0.0 --port 8000
```

> **Not:** Windows Güvenlik Duvarı sorarsa **"Özel ağlar"** için erişime izin verin.

### 3. Telefondan Bağlanın ve Ana Ekrana Ekleyin (PWA)
Bilgisayarınızla aynı Wi-Fi ağına bağlı telefonunuzdan bilgisayarın yerel IP adresini öğrenin (`ipconfig` → `IPv4 Address`, örn. `192.168.1.42`) ve telefonun tarayıcısında şu adresi açın:

```text
http://<BILGISAYAR_IP>:8000
```

- **Android (Chrome):** Sağ üst menü → **Ana ekrana ekle / Uygulamayı yükle**
- **iOS (Safari):** Paylaş simgesi → **Ana Ekrana Ekle**
