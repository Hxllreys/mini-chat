# Mini Chat (Zayıf İnternet İçin Ultra Hafif Ortak Sohbet)

Tek ortak sohbet odalı, sıfır üyelikli, zayıf/kopan internet (1 diş Wi-Fi) için **Çevrimdışı Kuyruk (Offline Queue)** ve **Delta Polling** ile çalışan ultra hafif sohbet uygulaması.

## Özellikler
- **Sıfır Bağımlılık (Zero Dependencies):** `npm install` gerektirmez, yalnızca Node.js yerleşik modüllerini kullanır.
- **Sıfır Kurulum / Sıfır Üyelik:** İlk açılışta sadece tek seferlik takma ad ister ve cihazda (`localStorage`) saklar.
- **Çevrimdışı Kuyruk (`⏳` → `✓`):** Mesaj önce cihaz hafızasına yazılır. İnternet kopsa bile silinmez; her 3.5 saniyede bir ve bağlantı geri geldiği an (`online` olayı) otomatik tekrar gönderilir.
- **Çift Mesaj Koruması (Idempotency):** Zayıf bağlantıda yanıt kaybolup mesaj tekrar gönderilse bile `cid` kontrolü sayesinde sunucuda iki kez oluşmaz.
- **Sıfıra Yakın Veri Tüketimi:** `GET /api/messages?after_id=X` ile yalnızca yeni mesajlar çekilir. Yeni mesaj yoksa sunucu `204 No Content` (0 byte gövde) döner.
- **PWA Desteği:** Telefonun tarayıcısından "Ana Ekrana Ekle" ile uygulama gibi kurulabilir, çevrimdışıyken bile açılır ve geçmişi gösterir.

## Dosya Yapısı
```text
mini-chat/
├── server.js            # Tek dosya Node.js backend + atomik JSON kayıt
├── package.json
├── data/                # Otomatik oluşur (messages.json burada saklanır)
└── public/
    ├── index.html       # Tek sayfa karanlık tema arayüz (HTML + CSS + Vanilla JS)
    ├── manifest.json    # PWA manifesti
    ├── sw.js            # Çevrimdışı açılış için Service Worker
    └── icon.svg         # Uygulama ikonu
```

## Windows Kurulum ve Çalıştırma

### 1. Sunucuyu Yerelde Başlatma
Node.js (v16+) yüklü olması yeterlidir (`npm install` gerekmez):

```powershell
cd C:\Users\07srd\Desktop\mini-chat
node server.js
```

Tarayıcıdan test etmek için: `http://localhost:3000`

*(Farklı bir port kullanmak istersen: `$env:PORT=8080; node server.js`)*

### 2. Cloudflare Tunnel ile İnternete Açma
İki kişinin farklı ağlardan (telefon mobil verisi / 1 diş Wi-Fi) bağlanabilmesi için:

1. **Cloudflared kurulumu (ilk kez kuruyorsan):**
   ```powershell
   winget install --id Cloudflare.cloudflared
   ```
   *(Kurulumdan sonra yeni bir PowerShell penceresi aç.)*

2. **Tüneli başlat (ikinci bir PowerShell penceresinde):**
   ```powershell
   cloudflared tunnel --url http://localhost:3000
   ```

3. Terminalde çıkan `https://xxxx-xxxx.trycloudflare.com` adresini diğer kişiyle paylaşman yeterli. İkiniz de o linki telefondan açıp "Ana Ekrana Ekle" yapabilirsiniz.
