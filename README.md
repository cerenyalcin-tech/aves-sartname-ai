# AVES

TEKNOFEST 2027 Savaşan İHA yarışmasına hazırlanan AVES İHA Takımı için geliştirilmiş şartname asistanı, takım içi sohbet ve uçuş testi web uygulaması (PWA).

## Özellikler

- **Şartname Asistanı (`Şartname AI`):** Yüklü şartname PDF'ini sayfa numaralarıyla indeksler. Soruları `[Sayfa X]` kaynak rozetleriyle yanıtlar; rozetlere tıklandığında ilgili şartname sayfası açılır. Tek tıkla genel özet ve modül bazlı soru-cevap (`Beni Bilgilendir`) akışı içerir.
- **Kalıcı Ekip Hafızası (`AI'ya Öğret`):** Şartnamede yer almayan saha kuralları ve mail grubu güncellemeleri veritabanına kaydedilir. Asistan her sorguda hem resmi PDF'i hem ekip notlarını kontrol eder ve ekip bilgisini öğreten üyenin adıyla (`[Ekip Notu — İsim]`) belirtir.
- **Gerçek Zamanlı Takım Sohbeti (`Team Chat`):** Kullanıcı adı ve şifreyle (`bcrypt` + `HttpOnly` oturum çerezi) giriş yapılan ortak takım odası. WebSocket üzerinden anlık mesajlaşma, bağlantı kopmasında otomatik polling yedeği ve kalıcı mesaj geçmişi sunar.
- **Uçuş Testi:** HTML5 Canvas üzerinde çalışan 60 FPS İHA uçuş simülasyonu. Hedef kilitlenme, Kamikaze QR, HSS ve uçuş sınırı ihlal cezaları, çarpışma fiziği ile kullanıcı adlı en yüksek skor kaydını destekler.
- **Mobil Öncelikli PWA:** `manifest.json` ve Network-First çalışan Service Worker (`sw.js`) ile telefonlarda ana ekrana eklenerek kullanılabilir.

## Kullanılan Teknolojiler

- **Backend:** Python 3.12, FastAPI, Uvicorn, WebSockets
- **AI & Doküman İşleme:** Google GenAI SDK (`gemini-3.5-flash-lite`, `gemini-embedding-001`), PyMuPDF (`pymupdf`), NumPy (kosinüs benzerliği + Türkçe anahtar kelime hibrit arama)
- **Veritabanı & Güvenlik:** PostgreSQL (`DATABASE_URL`, `psycopg`) / yerel geliştirme için otomatik SQLite (WAL modu) yedeği, `bcrypt`, `HttpOnly` / `SameSite=Lax` oturum çerezleri, istek hız sınırlama (rate limiting)
- **Frontend & PWA:** Vanilla JavaScript, HTML5 Canvas, CSS3, Service Worker, Web App Manifest
- **Dağıtım:** Render.com (`render.yaml`), keep-alive için `GET /health` endpoint'i

## Kurulum

Proje klasöründe sanal ortam oluşturup bağımlılıkları kurun:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Ortam değişkenleri dosyasını oluşturun ve `GEMINI_API_KEY` değerini ekleyin (üretim ortamında kalıcı PostgreSQL için opsiyonel olarak `DATABASE_URL` tanımlanabilir; boş bırakıldığında yerel SQLite kullanılır):

```powershell
Copy-Item .env.example .env
```

Varsayılan şartname PDF'ini (`2026_SAVASAN_İHA_YARISMA_SARTNAMESİ_TR_v1.4_Q373N.pdf`) `data/` klasörüne yerleştirin veya uygulama açıldıktan sonra üst bardaki **PDF Değiştir** butonundan yükleyin.

Sunucuyu başlatın:

```powershell
uvicorn main:app --host 0.0.0.0 --port 8000
```

> **Not:** Windows Güvenlik Duvarı izin isterse **Özel ağlar** seçeneğini onaylayın.

### Mobil Erişim (Yerel Ağ)

Bilgisayarla aynı Wi-Fi ağına bağlı telefondan erişmek için terminalde `ipconfig` çalıştırıp `IPv4 Address` değerini öğrenin (ör. `192.168.1.42`) ve telefonun tarayıcısından aşağıdaki adresi açın:

```text
http://<BILGISAYAR_IP>:8000
```

- **Android (Chrome):** Sağ üst menü > **Ana ekrana ekle / Uygulamayı yükle**
- **iOS (Safari):** Paylaş simgesi > **Ana Ekrana Ekle**
