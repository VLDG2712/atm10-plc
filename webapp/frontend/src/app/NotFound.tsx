import { Link } from "react-router";
import { Compass } from "lucide-react";
import { Empty } from "../ui/Panel";
import { Button } from "../ui/Button";

export function NotFound() {
  return (
    <Empty icon={<Compass className="size-5" />} title="Nothing here" action={<Link to="/"><Button variant="primary">Back to the plant</Button></Link>}>
      This page doesn't exist. The link may be from an older version of the app.
    </Empty>
  );
}
