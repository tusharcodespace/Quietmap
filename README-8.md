# QuietMap 🎧📍

A live sound map of the campus. Find the quietest place to study, right now.

**Live demo:** https://zfyhe6yvz3vmosg763m6okn2ly0ubyod.lambda-url.ap-southeast-2.on.aws/

## What it does
- Colour-coded campus map: **Quiet** (< 55 dB), **Moderate** (55-68), **Loud** (68+)
- Students pick a spot and measure noise for 5 seconds in the browser
- **Study Spot Oracle** predicts the quietest spots for any hour, based on the past week
- **Privacy first:** the microphone is only used to compute loudness in the browser. No audio is recorded, stored or sent. Only one number reaches AWS.

> Values are approximate and not a calibrated sound meter.

## Architecture
```
Browser (HTML/JS, Web Audio API)
        |
        v
Lambda Function URL  ->  Lambda (Node.js 20)  ->  DynamoDB
        (serves the page + JSON API)             (readings, 30-day TTL)
```

## Files
| File | Purpose |
|------|---------|
| `index.mjs` | Lambda handler: serves the page and the API |
| `index.html` | Front end (map, measuring, Oracle) |

## Deploy on AWS

1. **DynamoDB table** `QuietMapReadings`
   - Partition key: `spot` (String), Sort key: `ts` (Number)
   - Enable TTL on the attribute `expiresAt`
2. **Lambda function**
   - Runtime: Node.js 20.x, handler `index.handler`
   - Zip `index.mjs` and `index.html` together and upload (the AWS SDK v3 is already included in the runtime)
   - Environment variables (optional): `TABLE_NAME`, `TZ_OFFSET_MIN` (default 330 for India), `ALLOW_DEMO` (`false` to disable demo loading)
3. **Permissions:** add this to the function's execution role
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": ["dynamodb:PutItem", "dynamodb:Query", "dynamodb:BatchWriteItem"],
       "Resource": "arn:aws:dynamodb:*:*:table/QuietMapReadings"
     }]
   }
   ```
4. **Function URL:** Configuration → Function URL → Create → Auth type `NONE`. Open the URL.

Customise the campus spots in the `SPOTS` array at the top of `index.mjs`.

## Tech
AWS Lambda · DynamoDB · Lambda Function URL · Node.js · Web Audio API · vanilla JS/SVG

## License
MIT
