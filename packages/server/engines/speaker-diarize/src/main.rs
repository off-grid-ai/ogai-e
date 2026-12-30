//! speaker-diarize <16 kHz mono WAV> <models dir>
//!
//! Prints who spoke when as JSON: {"turns":[{"start","end","speaker"}],"voices":{"S1":[…]}}.
//! Speakers are told apart by pyannote Community-1 (segmentation, WeSpeaker embeddings, PLDA and
//! VBx clustering) as speakrs runs it on the CPU. Each speaker's voice is the average of the
//! embeddings clustered to them, which is how a caller knows the same person again in another recording.
//! The models are read from <models dir> and never downloaded.

use std::collections::BTreeMap;
use std::path::Path;
use std::process::ExitCode;

use serde::Serialize;
use speakrs::{ExecutionMode, OwnedDiarizationPipeline};

#[derive(Serialize)]
struct Turn {
    start: f64,
    end: f64,
    speaker: String,
}

#[derive(Serialize)]
struct Output {
    turns: Vec<Turn>,
    voices: BTreeMap<String, Vec<f32>>,
}

fn label(cluster: usize) -> String {
    format!("S{}", cluster + 1)
}

fn read_wav(path: &Path) -> Result<Vec<f32>, String> {
    let mut reader = hound::WavReader::open(path).map_err(|e| e.to_string())?;
    let spec = reader.spec();
    if spec.channels != 1 || spec.sample_rate != 16_000 || spec.bits_per_sample != 16 {
        return Err("expected a 16 kHz mono 16-bit WAV".into());
    }
    reader
        .samples::<i16>()
        .map(|s| s.map(|x| f32::from(x) / 32768.0).map_err(|e| e.to_string()))
        .collect()
}

fn run(audio: &Path, models: &Path) -> Result<Output, String> {
    let samples = read_wav(audio)?;
    let mut pipeline = OwnedDiarizationPipeline::from_dir(models, ExecutionMode::Cpu)
        .map_err(|e| e.to_string())?;
    let result = pipeline.run(&samples).map_err(|e| e.to_string())?;

    // A speaker's voice: the mean of every chunk embedding clustered to them.
    let mut sums: BTreeMap<usize, (Vec<f32>, f32)> = BTreeMap::new();
    let (chunks, locals, dims) = result.embeddings.dim();
    for c in 0..chunks {
        for s in 0..locals {
            let Ok(cluster) = usize::try_from(result.hard_clusters[[c, s]]) else { continue };
            let embedding: Vec<f32> = (0..dims).map(|d| result.embeddings[[c, s, d]]).collect();
            if embedding.iter().any(|x| !x.is_finite()) {
                continue;
            }
            let (sum, count) = sums.entry(cluster).or_insert_with(|| (vec![0.0; dims], 0.0));
            for (d, x) in embedding.iter().enumerate() {
                sum[d] += x;
            }
            *count += 1.0;
        }
    }

    let turns = result
        .exclusive_segments
        .iter()
        .map(|segment| Turn {
            start: segment.start,
            end: segment.end,
            speaker: segment
                .speaker
                .strip_prefix("SPEAKER_")
                .and_then(|n| n.parse::<usize>().ok())
                .map_or_else(|| segment.speaker.clone(), label),
        })
        .collect();
    let voices = sums
        .into_iter()
        .map(|(cluster, (sum, count))| (label(cluster), sum.iter().map(|x| x / count).collect()))
        .collect();
    Ok(Output { turns, voices })
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 3 {
        eprintln!("usage: speaker-diarize <16 kHz mono WAV> <models dir>");
        return ExitCode::FAILURE;
    }
    match run(Path::new(&args[1]), Path::new(&args[2])) {
        Ok(output) => {
            println!("{}", serde_json::to_string(&output).expect("output serialises"));
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("speaker-diarize: {error}");
            ExitCode::FAILURE
        }
    }
}
