// Runs llama-bench from the OGAI-E engine pack, which ships it as libllama-bench-impl.so.
int llama_bench(int, char **);
int main(int argc, char **argv) { return llama_bench(argc, argv); }
