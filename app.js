const Homey = require('homey');
const crypto = require('crypto');
const fs = require('fs/promises');
const http = require('http');
const https = require('https');
const path = require('path');

const DEFAULT_COMPLETION_PATH = '/v1/chat/completions';
const DEFAULT_TTS_PATH = '/v1/audio/speech';
const APP_ID = 'com.glacialengineering.homey.genericai';
const TTS_DIR = '/userdata/tts';
const TTS_MAX_AGE_MS = 30 * 60 * 1000;
const TTS_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

class GenericAIApp extends Homey.App {
  async onInit() {
    await this.ensureTtsDir();
    await this.cleanupOldTtsFiles();
    this.ttsCleanupInterval = setInterval(() => {
      this.cleanupOldTtsFiles().catch((err) => this.error(err));
    }, TTS_CLEANUP_INTERVAL_MS);

    this.homey.flow
      .getActionCard('completion')
      .registerRunListener(async (args) => this.runCompletion(args));

    const ttsAction = this.homey.flow.getActionCard('text_to_speech');
    ttsAction.registerRunListener(async (args) => this.runTextToSpeech(args));
    ttsAction.registerArgumentAutocompleteListener('voice', async (query, args) => {
      const voices = this.getTtsVoices();
      const q = (query || '').toLowerCase();
      return voices
        .filter((voice) => {
          const name = this.humanizeVoice(voice).toLowerCase();
          return name.includes(q) || voice.toLowerCase().includes(q);
        })
        .map((voice) => ({ id: voice, name: this.humanizeVoice(voice) }));
    });

    this.homey.flow
      .getConditionCard('ai_yes_no')
      .registerRunListener(async (args) => this.runAiYesNo(args));
  }

  async runCompletion(args) {
    const settings = this.getSettings();
    const model = settings.completionModel;

    if (!model) {
      throw new Error('No completion model configured. Set a default model in app settings.');
    }

    const data = await this.openAiJson(settings.completionPath || DEFAULT_COMPLETION_PATH, {
      model,
      messages: [
        {
          role: 'user',
          content: args.text,
        },
      ],
      temperature: Number(settings.temperature ?? 0.7),
    });

    const text = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text;

    if (!text) {
      throw new Error('Completion response did not include choices[0].message.content or choices[0].text.');
    }

    return {
      response: text,
    };
  }

  async runAiYesNo(args) {
    const settings = this.getSettings();
    const model = settings.completionModel;

    if (!model) {
      throw new Error('No completion model configured. Set a default model in app settings.');
    }

    const fact = args.fact || '';
    const question = args.question || '';
    const prompt = `Fact/Scene: ${fact}\n\nQuestion: ${question}\n\nOnly answer yes or no, one word only:`;
    const data = await this.openAiJson(settings.completionPath || DEFAULT_COMPLETION_PATH, {
      model,
      messages: [
        {
          role: 'user',
          content: prompt,
        },
      ],
      temperature: Number(settings.temperature ?? 0.7),
    });

    const text = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text;

    if (!text) {
      throw new Error('Completion response did not include choices[0].message.content or choices[0].text.');
    }

    const answer = text.trim().toLowerCase();
    this.log(`AI yes/no fact: "${fact}" question: "${question}" => answer: "${answer}"`);
    return answer.startsWith('yes');
  }

  async runTextToSpeech(args) {
    const settings = this.getSettings();
    const model = settings.ttsModel;
    const voiceArg = typeof args.voice === 'string' ? args.voice : args.voice?.id;
    const voice = voiceArg || settings.ttsVoices[0] || 'alloy';
    const format = args.format || settings.ttsFormat || 'mp3';

    if (!model) {
      throw new Error('No TTS model configured. Set a default model in app settings.');
    }

    if (!voice) {
      throw new Error('No TTS voice configured. Set a default voice in app settings or provide one in the Flow card.');
    }

    const audio = await this.openAiBinary(settings.ttsPath || DEFAULT_TTS_PATH, {
      model,
      voice,
      input: args.text,
      response_format: format,
    });
    const audioFilename = await this.writeTtsFile(audio, format);
    const audioUrl = this.getTtsUrl(settings.homeyBaseUrl, audioFilename);
    this.log(`Wrote TTS audio file ${path.join(TTS_DIR, audioFilename)} available at ${audioUrl}`);

    return {
      audio_url: audioUrl,
      audio_mime_type: this.getAudioMimeType(format),
      audio_format: format,
      audio_filename: audioFilename,
    };
  }

  async writeTtsFile(audio, format) {
    await this.ensureTtsDir();
    const filename = `${Math.floor(Date.now() / 1000)}-${crypto.randomUUID()}.${this.getAudioExtension(format)}`;
    await fs.writeFile(path.join(TTS_DIR, filename), audio);
    return filename;
  }

  async ensureTtsDir() {
    await fs.mkdir(TTS_DIR, { recursive: true });
  }

  async cleanupOldTtsFiles() {
    await this.ensureTtsDir();
    const now = Date.now();
    const entries = await fs.readdir(TTS_DIR, { withFileTypes: true });

    await Promise.all(entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const filePath = path.join(TTS_DIR, entry.name);
        const stat = await fs.stat(filePath);

        if (now - stat.mtimeMs > TTS_MAX_AGE_MS) {
          await fs.unlink(filePath);
        }
      }));
  }

  async openAiJson(path, payload) {
    const response = await this.openAiRequest(path, {
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: Buffer.from(JSON.stringify(payload)),
    });

    return JSON.parse(response.body.toString('utf8'));
  }

  async openAiBinary(path, payload) {
    const response = await this.openAiRequest(path, {
      headers: {
        'content-type': 'application/json',
        accept: '*/*',
      },
      body: Buffer.from(JSON.stringify(payload)),
    });

    return response.body;
  }

  async openAiRequest(path, options) {
    const settings = this.getSettings();
    const url = new URL(path, this.normalizeBaseUrl(settings.endpointUrl));
    const body = options.body || Buffer.alloc(0);
    const transport = url.protocol === 'http:' ? http : https;

    return new Promise((resolve, reject) => {
      const request = transport.request(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${settings.apiKey}`,
          'content-length': body.length,
          ...options.headers,
        },
      }, (response) => {
        const chunks = [];

        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const responseBody = Buffer.concat(chunks);

          if (response.statusCode < 200 || response.statusCode >= 300) {
            reject(new Error(`OpenAI-compatible endpoint returned HTTP ${response.statusCode}: ${responseBody.toString('utf8')}`));
            return;
          }

          resolve({
            statusCode: response.statusCode,
            headers: response.headers,
            body: responseBody,
          });
        });
      });

      request.on('error', reject);
      request.write(body);
      request.end();
    });
  }

  getSettings() {
    const endpointUrl = this.homey.settings.get('endpointUrl');
    const apiKey = this.homey.settings.get('apiKey');
    const homeyBaseUrl = this.homey.settings.get('homeyBaseUrl');

    if (!endpointUrl) {
      throw new Error('OpenAI-compatible endpoint URL is not configured.');
    }

    if (!apiKey) {
      throw new Error('OpenAI-compatible API key is not configured.');
    }

    return {
      endpointUrl,
      apiKey,
      homeyBaseUrl,
      completionModel: this.homey.settings.get('completionModel') || 'gpt-4o-mini',
      completionPath: this.homey.settings.get('completionPath') || DEFAULT_COMPLETION_PATH,
      temperature: this.homey.settings.get('temperature'),
      ttsModel: this.homey.settings.get('ttsModel') || 'tts-1',
      ttsVoices: this.getTtsVoices(),
      ttsPath: this.homey.settings.get('ttsPath') || DEFAULT_TTS_PATH,
      ttsFormat: this.homey.settings.get('ttsFormat') || 'mp3',
    };
  }

  getTtsVoices() {
    const raw = this.homey.settings.get('ttsVoices');
    if (!raw) return ['alloy'];
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : ['alloy'];
      } catch (err) {
        return ['alloy'];
      }
    }
    return ['alloy'];
  }

  humanizeVoice(voice) {
    return voice
      .split(/[\s_]+/)
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');
  }

  normalizeBaseUrl(value) {
    return value.endsWith('/') ? value : `${value}/`;
  }

  getTtsUrl(homeyBaseUrl, filename) {
    if (!homeyBaseUrl) {
      throw new Error('Homey base URL is not configured. Set it to your Homey URL, for example https://your-homey.');
    }

    return `${homeyBaseUrl.replace(/\/$/, '')}/app/${APP_ID}/userdata/tts/${encodeURIComponent(filename)}`;
  }

  getAudioMimeType(format) {
    switch (format) {
      case 'aac':
        return 'audio/aac';
      case 'flac':
        return 'audio/flac';
      case 'opus':
        return 'audio/opus';
      case 'pcm':
        return 'audio/L16';
      case 'wav':
        return 'audio/wav';
      case 'mp3':
      default:
        return 'audio/mpeg';
    }
  }

  getAudioExtension(format) {
    switch (format) {
      case 'aac':
      case 'flac':
      case 'opus':
      case 'pcm':
      case 'wav':
      case 'mp3':
        return format;
      default:
        return 'mp3';
    }
  }
}

module.exports = GenericAIApp;
