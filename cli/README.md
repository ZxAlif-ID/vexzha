# Vexzha CLI (`@zxalif/vexzha`)

Cross-platform terminal downloader sharing Vexzha's clean-room scraper core and pure-JS PDF 1.4 writer.

## Commands

```bash
# Probe Node, scraper bundle SHA-256, ffmpeg/yt-dlp/gallery-dl, and Cloak-Waguri
node cli/index.js doctor

# Inspect extracted metadata & streams as JSON
node cli/index.js --json "https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4"

# Export image carousel or Community Post images directly to PDF
node cli/index.js -p "https://www.instagram.com/p/..."

# Download audio only
node cli/index.js -a "https://soundcloud.com/..."

# Batch process URLs from a text file
node cli/index.js --batch urls.txt -o ./downloads
```
