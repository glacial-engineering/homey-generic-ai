# Generic AI

Athom Homey smart-home app for connecting Flows to OpenAI-compatible AI endpoints.

## Features

- Configure an OpenAI-compatible endpoint URL and API key in app settings
- Advanced Flow action: send text to a chat completions endpoint and return the response as a token
- Advanced Flow action: send text to a speech endpoint, write generated audio to `/userdata/tts`, and return the public file URL as a token

## Notes

Homey action cards that return tokens are only available in Advanced Flow. The completion response is returned as the `response` token.

The speech endpoint writes audio files to `/userdata/tts` with timestamp-prefixed unique filenames. Files older than 30 minutes are deleted by a background cleanup task. The TTS card returns `audio_url`, `audio_mime_type`, `audio_format`, and `audio_filename` tokens.

## Settings

- Endpoint URL, for example `https://api.openai.com`
- API key
- Homey base URL, for example `https://your-homey`
- Completion path, default `/v1/chat/completions`
- Completion model, default `gpt-4o-mini`
- Speech path, default `/v1/audio/speech`
- Speech model, default `tts-1`
- Speech voices, configurable list of voice names (default `alloy`)
- Speech format, default `mp3`

## Development

```bash
homey app run --remote
homey app validate --level debug
```
