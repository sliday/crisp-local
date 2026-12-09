// swift-tools-version: 6.2
import PackageDescription
let package = Package(name: "CrispASR", platforms: [.macOS(.v14)], dependencies: [.package(url:"https://github.com/FluidInference/FluidAudio.git", revision:"5be40c5efd544dfa8dcc6feea22c8068e5a10763", traits:[])], targets:[.executableTarget(name:"LocalASR",dependencies:[.product(name:"FluidAudio",package:"FluidAudio")])])
